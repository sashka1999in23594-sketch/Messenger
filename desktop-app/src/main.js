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
  if (!hidden || (!tray && !isMac)) mainWindow.once('ready-to-show', () => !reconnecting && showMainWindow());
  void startBackgroundUpdates()();
  startSiteUpdates();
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

/**
 * Обновление самого Sunnet на сервере. Выкладка закончилась — номер сборки в /health
 * стал другим: окно сразу закрывается, маленькое окно обновления качает свежую
 * версию, и Sunnet открывается уже обновлённым.
 */
const SITE_CHECK_MS = 20_000;
let siteBuild = null;
function startSiteUpdates() {
  setInterval(async () => {
    if (updating || checking || reconnecting || !mainWindow || mainWindow.isDestroyed()) return;
    const build = await fetchBuild();
    if (!build) return;
    if (!siteBuild) siteBuild = build;
    if (build === siteBuild || (await inCall())) return;
    updating = true;
    try {
      await applySiteUpdate();
      siteBuild = build;
    } finally {
      updating = false;
    }
  }, SITE_CHECK_MS).unref?.();
}

async function applySiteUpdate() {
  const contents = mainWindow.webContents;
  const visible = mainWindow.isVisible() && !mainWindow.isMinimized();
  if (visible) {
    mainWindow.hide();
    openLauncher();
    setLauncher({ phase: 'site', percent: 0 });
  }
  const started = Date.now();
  // Сколько файлов новой версии уже получено — это и есть прогресс
  const filter = { urls: [`${APP_ORIGIN}/*`] };
  let asked = 0;
  let got = 0;
  const tick = () => setLauncher({ phase: 'site', percent: asked ? Math.min(99, (got / Math.max(asked, 12)) * 100) : 0 });
  contents.session.webRequest.onSendHeaders(filter, () => void asked++);
  contents.session.webRequest.onCompleted(filter, () => (got++, tick()));
  await contents.session.clearCache().catch(() => {});
  await contents.session.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] }).catch(() => {});
  await withTimeout(mainWindow.loadURL(SITE_URL, { extraHeaders: 'Cache-Control: no-cache\n' }), 60_000).catch(() => {});
  await delay(Math.max(600, 1600 - (Date.now() - started)));
  contents.session.webRequest.onSendHeaders(null);
  contents.session.webRequest.onCompleted(null);
  if (!visible) return;
  setLauncher({ phase: 'site', percent: 100 });
  await delay(350);
  closeLauncher();
  showMainWindow();
}

// ─── Сервер ──────────────────────────────────────────────────────────────────

/** Одна попытка проверки — не дольше этого: зависший запрос не должен ничего останавливать */
const PROBE_TIMEOUT_MS = 8_000;

/** Номер сборки сайта или null, если сервер не отвечает (идёт перезапуск, нет сети). */
async function fetchBuild() {
  const ask = async (doFetch) => {
    const res = await doFetch(HEALTH_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).build || 'unknown';
  };
  try {
    // Два сетевых стека параллельно: Chromium (net) и Node — какой ответит первым
    return await Promise.any([withTimeout(ask(net.fetch), PROBE_TIMEOUT_MS), withTimeout(ask(fetch), PROBE_TIMEOUT_MS)]);
  } catch {
    return null;
  }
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
    void reconnect();
  });

  // Сервер перезапускается — вместо «Bad Gateway» окно подключения.
  contents.on('did-navigate', (_event, url, httpCode) => {
    const serverDown = httpCode >= 502 && httpCode <= 504;
    if (serverDown && originOf(url) === APP_ORIGIN) void reconnect();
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
    void reconnect();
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

// Страница не открылась (нет сети или сервер перезапускается): главное окно прячется,
// вместо него — то же маленькое окно, что и при обновлении. Связь вернулась — открываемся.
let reconnecting = false;
async function reconnect() {
  if (reconnecting || quitting || !mainWindow || mainWindow.isDestroyed()) return;
  reconnecting = true;
  const visible = mainWindow.isVisible();
  mainWindow.hide();
  if (visible || !tray) {
    if (!launcher) openLauncher();
    setLauncher({ phase: 'connecting' });
  }
  let build = null;
  while (!quitting && mainWindow && !mainWindow.isDestroyed() && !(build = await fetchBuild())) await delay(1500);
  if (quitting || !mainWindow || mainWindow.isDestroyed()) return;
  siteBuild = build;
  await withTimeout(mainWindow.loadURL(SITE_URL, { extraHeaders: 'Cache-Control: no-cache\n' }), 30_000).catch(() => {});
  reconnecting = false;
  closeLauncher();
  if (visible) showMainWindow();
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
