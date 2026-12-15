'use strict';
// Sunnet для компьютера. Запуск — как у игровых лаунчеров: сначала маленькое
// окно с солнцем (проверка и установка обновлений, подключение к серверу),
// потом главное окно с сайтом Sunnet. Вместе с системой приложение стартует
// свёрнутым в трей: сообщения приходят, обновления ставятся сами.
// Вся логика мессенджера живёт на сайте; здесь — окна, разрешения, ссылки,
// обновления и ярлыки Sunnet/Lynnet.

const path = require('node:path');
const { app, BrowserWindow, Menu, net, session } = require('electron');
const { resolveSiteUrl } = require('./config');
const windowState = require('./window-state');
const { originOf, setupNavigation, setupPermissions } = require('./security');
const { attachContextMenu, buildAppMenu } = require('./menu');
const { isNight, watchDayNight } = require('./daynight');
const { syncShortcuts } = require('./shortcuts');
const updates = require('./updater');
const { createTray, ensureAutostart } = require('./tray');
const { openInApp, setupInApp } = require('./inapp');

const SITE_URL = resolveSiteUrl();
const APP_ORIGIN = new URL(SITE_URL).origin;
const HEALTH_URL = new URL('/api/v1/health', SITE_URL).href;
const BACKGROUND = '#0b0b14'; // фон окна, пока сайт загружается
const isMac = process.platform === 'darwin';
const { delay, withTimeout } = updates;

let mainWindow = null;
let launcher = null;
let tray = null;
let quitting = false;
let lastCrashAt = 0;
let bootHealed = false;
let dayNight = null;

app.enableSandbox(); // песочница для всех страниц, без исключений
if (process.platform === 'win32') app.setAppUserModelId('app.spaceup.desktop'); // нужно для уведомлений Windows

// Второй запуск не открывает вторую копию, а показывает уже открытое окно.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => (launcher && !launcher.isDestroyed() ? launcher.focus() : showMainWindow()));
  app.whenReady().then(start);
}

async function start() {
  Menu.setApplicationMenu(buildAppMenu({ isDev: !app.isPackaged }));
  app.setAboutPanelOptions({ applicationName: 'Sunnet', copyright: '© Sunnet' });

  const ses = session.defaultSession;
  // На macOS проверка орфографии системная и язык выбирает сама.
  if (!isMac) {
    try {
      ses.setSpellCheckerLanguages(['ru', 'en-US']);
    } catch {
      // словари недоступны — работаем без проверки орфографии
    }
  }
  setupPermissions(ses, APP_ORIGIN);
  // Встроенный браузер: сайты и сторонние приложения открываются внутри Sunnet
  setupInApp({
    appOrigin: APP_ORIGIN,
    siteSession: ses,
    icon: process.platform === 'linux' ? path.join(__dirname, '..', 'build', 'icons', '256x256.png') : undefined,
    onBadge: (badge) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const js = `window.__sunnetAppBadge && window.__sunnetAppBadge(${JSON.stringify(badge)})`;
      mainWindow.webContents.executeJavaScript(js).catch(() => {});
    },
    onSearch: (q) => {
      showMainWindow();
      mainWindow?.webContents.loadURL(new URL(`/browser?q=${encodeURIComponent(q)}`, SITE_URL).href).catch(() => {});
    },
  });
  ensureAutostart();

  try {
    tray = createTray({ onOpen: showMainWindow, onQuit: quit, night: isNight() });
  } catch {
    tray = null; // в некоторых окружениях Linux трея нет — работаем без него
  }
  // Ночью значки, ярлыки и трей — луна и «Lynnet», днём — закат и «Sunnet»
  dayNight = watchDayNight(
    () => mainWindow,
    (night) => {
      syncShortcuts(night);
      tray?.setNight(night);
    },
  );
  app.on('activate', showMainWindow); // клик по значку в Dock

  const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAsHidden || updates.consumeHiddenMarker();
  createWindow();
  loadSite();
  if (!hidden || (!tray && !isMac)) mainWindow.once('ready-to-show', showMainWindow);
  void startBackgroundUpdates()();
}

// ─── Окно запуска ────────────────────────────────────────────────────────────

function openLauncher() {
  launcher = new BrowserWindow({
    width: 440,
    height: 340,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    center: true,
    title: 'Sunnet',
    backgroundColor: '#15110f',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  launcher.loadFile(path.join(__dirname, 'launcher.html'), { query: { night: isNight() ? '1' : '0' } }).catch(() => {});
  launcher.once('ready-to-show', () => launcher?.show());
  // Крестик в окне запуска — как «Отмена» у лаунчеров: приложение закрывается
  launcher.on('closed', () => {
    const cancelled = !!launcher;
    launcher = null;
    if (cancelled && !(mainWindow && mainWindow.isVisible())) quit();
  });
}

function setLauncher(state) {
  if (!launcher || launcher.isDestroyed()) return;
  const js = `window.launcher && window.launcher(${JSON.stringify(state)})`;
  // Страница ещё грузится — отправим, когда загрузится
  if (launcher.webContents.isLoading()) launcher.webContents.once('did-finish-load', () => launcher?.webContents.executeJavaScript(js).catch(() => {}));
  else launcher.webContents.executeJavaScript(js).catch(() => {});
}

function closeLauncher() {
  const win = launcher;
  launcher = null; // закрываем сами — это не отмена
  if (win && !win.isDestroyed()) win.close();
}

const UPDATE_CHECK_MS = 60_000;
let updating = false;
let checking = false;

/** Идёт ли звонок — посреди разговора не обновляемся. */
async function inCall() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const js = "!!document.querySelector('.room-win, .room-mobile, .room-pill, .call-screen, .call-pill')";
  return withTimeout(mainWindow.webContents.executeJavaScript(js), 2000).catch(() => false);
}

/**
 * Обновления, пока приложение открыто: вышла новая версия — главное окно
 * закрывается, появляется окно обновления с прогрессом, установка и перезапуск.
 * Во время звонка ждём, пока он закончится. Свёрнуто в трей — ставим тихо.
 */
function startBackgroundUpdates() {
  const check = async () => {
    if (updating || checking) return;
    checking = true;
    try {
      const info = await updates.findUpdate(15_000);
      if (!info || await inCall()) return;
      updating = true;
      await applyUpdate(info);
    } finally {
      checking = false;
    }
  };
  const applyUpdate = async (info) => {
    const visible = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
    if (!visible) {
      try {
        await updates.download();
        quitting = true;
        updates.install({ hidden: true });
      } catch {
        updating = false;
      }
      return;
    }
    mainWindow.hide();
    openLauncher();
    setLauncher({ phase: 'downloading', version: info.version, percent: 0 });
    try {
      await updates.download((p) =>
        setLauncher({ phase: 'downloading', version: info.version, percent: p.percent, transferred: p.transferred, total: p.total, speed: p.bytesPerSecond }),
      );
      setLauncher({ phase: 'installing' });
      await delay(900);
      quitting = true;
      updates.install();
    } catch {
      setLauncher({ phase: 'error', text: 'Не получилось обновиться — продолжаем в текущей версии' });
      await delay(1800);
      closeLauncher();
      showMainWindow();
      updating = false;
    }
  };
  setInterval(() => void check(), UPDATE_CHECK_MS);
  return check;
}

// ─── Сервер ──────────────────────────────────────────────────────────────────

/** Одна попытка проверки — не дольше этого: зависший запрос не должен останавливать загрузку */
const PROBE_TIMEOUT_MS = 8_000;
/** Сколько ждём ответа проверки, прежде чем всё равно открыть сайт */
const OPEN_ANYWAY_MS = 30_000;

/** Сервер ответил хоть чем-то, кроме «шлюз недоступен» (502–504, пока Render будит сервер). */
async function serverAnswers() {
  const check = async (doFetch) => {
    const res = await doFetch(HEALTH_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  };
  try {
    // Два сетевых стека параллельно: Chromium (net) и Node — какой ответит первым
    return await Promise.any([withTimeout(check(net.fetch), PROBE_TIMEOUT_MS), withTimeout(check(fetch), PROBE_TIMEOUT_MS)]);
  } catch {
    return false;
  }
}

/** Ждём, пока сервер проснётся (или крайний срок — тогда загрузка сайта дождётся его сама). */
async function waitForServer(alive) {
  const deadline = Date.now() + OPEN_ANYWAY_MS;
  while (alive() && Date.now() < deadline) {
    if (await serverAnswers()) return true;
    await delay(1500);
  }
  return false;
}

// ─── Главное окно ────────────────────────────────────────────────────────────

function createWindow() {
  const state = windowState.load();
  mainWindow = new BrowserWindow({
    title: 'Sunnet',
    ...state.bounds,
    minWidth: windowState.MIN_SIZE.width,
    minHeight: windowState.MIN_SIZE.height,
    backgroundColor: BACKGROUND,
    show: false,
    autoHideMenuBar: !isMac, // Windows/Linux: меню появляется по Alt
    // В Linux значок окна берётся отсюда (в Windows и macOS — из самого приложения).
    ...(process.platform === 'linux'
      ? { icon: path.join(__dirname, '..', 'build', 'icons', '256x256.png') }
      : {}),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      spellcheck: true,
      // Не замедлять таймеры в свёрнутом окне: звонки и уведомления должны работать в фоне.
      backgroundThrottling: false,
    },
  });

  windowState.track(mainWindow);
  dayNight?.refresh();
  if (state.isMaximized) mainWindow.once('show', () => mainWindow?.maximize());

  const contents = mainWindow.webContents;
  setupNavigation(contents, APP_ORIGIN, openInApp);
  attachContextMenu(mainWindow);

  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // -3 (ERR_ABORTED) — загрузку прервала другая навигация, это не обрыв связи.
    if (!isMainFrame || code === -3 || originOf(url) !== APP_ORIGIN) return;
    wake();
  });

  // Сервер недоступен или ещё просыпается — вместо «Bad Gateway» экран загрузки.
  contents.on('did-navigate', (_event, url, httpCode) => {
    const serverDown = httpCode >= 502 && httpCode <= 504;
    if (serverDown && originOf(url) === APP_ORIGIN) wake();
  });

  // Страница загрузилась, но интерфейс не появился (устаревший кэш после обновления
  // сайта) — вместо чёрного экрана чистим кэш оболочки и грузим заново (один раз за запуск).
  contents.on('did-finish-load', () => {
    if (originOf(contents.getURL()) !== APP_ORIGIN) return;
    setTimeout(async () => {
      if (!mainWindow || mainWindow.isDestroyed() || bootHealed) return;
      const ok = await withTimeout(contents.executeJavaScript("!!document.getElementById('root')?.childElementCount"), 3000).catch(() => true);
      if (ok) return;
      bootHealed = true;
      const ses = contents.session;
      await ses.clearCache().catch(() => {});
      await ses.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }).catch(() => {});
      loadSite();
    }, 12_000);
  });

  // Страница упала — перезагружаем сайт, но не чаще раза в 30 секунд, чтобы не уйти в цикл.
  contents.on('render-process-gone', (_event, details) => {
    if (quitting || details.reason === 'clean-exit' || Date.now() - lastCrashAt < 30_000) return;
    lastCrashAt = Date.now();
    wake();
  });

  // Крестик прячет окно, а не закрывает Sunnet: сообщения и звонки продолжают приходить
  // (macOS — в Dock, Windows и Linux — значок у часов). Выход — из меню значка.
  mainWindow.on('close', (event) => {
    if (quitting || (!isMac && !tray)) return;
    event.preventDefault();
    // Закрыли окно во время звонка — завершаем звонок (в фоне остаётся свёрнутое окно, не звонок)
    mainWindow.webContents.executeJavaScript('window.__sunnetEndCall && window.__sunnetEndCall()').catch(() => {});
    if (mainWindow.isFullScreen()) {
      mainWindow.once('leave-full-screen', () => mainWindow.hide());
      mainWindow.setFullScreen(false);
    } else {
      mainWindow.hide();
    }
    tray?.hint();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function loadSite() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  // Грузим сайт, всегда сверяя index.html с сервером (no-cache на запрос), чтобы
  // приложение не показывало устаревшую версию после обновления сайта. Ассеты
  // хэшированы и остаются в кэше — лишнего трафика нет.
  // Ошибку загрузки обрабатывает did-fail-load, здесь её только гасим.
  mainWindow.loadURL(SITE_URL, { extraHeaders: 'Cache-Control: no-cache\n' }).catch(() => {});
}

// Связь пропала посреди работы: в окне — экран загрузки с закатом, пока сервер
// снова не ответит, затем Sunnet открывается сам.
let waking = 0;
function wake() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const run = ++waking;
  mainWindow
    .loadFile(path.join(__dirname, 'loading.html'), { query: { mode: 'reconnect', night: isNight() ? '1' : '0' } })
    .catch(() => {});
  const alive = () => run === waking && mainWindow && !mainWindow.isDestroyed();
  void (async () => {
    await delay(1000);
    await waitForServer(alive);
    if (!alive()) return;
    await withTimeout(mainWindow.webContents.executeJavaScript('window.sunnetReady && window.sunnetReady()'), 2000).catch(() => {});
    await delay(650);
    if (alive()) loadSite();
  })();
}

function showMainWindow() {
  if (!app.isReady()) return;
  if (launcher && !launcher.isDestroyed()) {
    launcher.focus();
    return;
  }
  if (!mainWindow) {
    createWindow();
    loadSite();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quit() {
  quitting = true;
  app.quit();
}

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});
