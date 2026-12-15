import type { Me } from '@omni/shared';
import { api, ApiError, onUnauthorized } from '../shared/api/client';
import { queryClient } from '../shared/api/query';
import { registerDevice } from '../shared/crypto/e2e';
import { useSession } from '../shared/stores/session';
import { toast } from '../shared/stores/ui';
import { confirm } from '../shared/ui/Modal';
import { sessionEvents, startRealtime, stopRealtime } from './realtime';
import { checkForAppUpdate } from '../shared/lib/appUpdate';

const ROTATE_INTERVAL = 12 * 60 * 60_000;
let rotation: number | undefined;

function stopRotation() {
  window.clearInterval(rotation);
  rotation = undefined;
}

function startRotation() {
  stopRotation();
  rotation = window.setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    const rotate = async () => {
      const last = Number(localStorage.getItem('sunnet.session-rotated') ?? 0);
      if (Date.now() - last < ROTATE_INTERVAL) return;
      await api.post('/auth/session/rotate');
      localStorage.setItem('sunnet.session-rotated', String(Date.now()));
    };
    if (navigator.locks) void navigator.locks.request('sunnet-session-rotation', rotate).catch(() => undefined);
    else void rotate().catch(() => undefined);
  }, 60_000);
}

/** Вызывается после успешного входа/регистрации и при старте с живым сеансом. */
export function enterSession(me: Me): void {
  useSession.getState().setMe(me);
  startRealtime();
  startRotation();
  // Публикуем ключ шифрования устройства (для секретных чатов)
  void registerDevice();
}

export function leaveSession(): void {
  stopRealtime();
  stopRotation();
  queryClient.clear();
  useSession.getState().setMe(null);
}

/**
 * Переключиться на другой привязанный к устройству аккаунт без повторного входа.
 * Сервер выдаёт новый сеанс для этого аккаунта, клиент перезагружает данные.
 */
export async function switchAccount(userId: string): Promise<void> {
  const { me } = await api.post<{ me: Me }>('/auth/accounts/switch', { userId });
  stopRealtime();
  queryClient.clear();
  enterSession(me);
  toast(`Вы в аккаунте @${me.username}`);
}

/**
 * Добавить ещё один аккаунт: показываем вход. Текущий аккаунт остаётся привязан
 * к устройству (его серверный сеанс жив), поэтому после входа можно переключаться
 * между обоими. Отмена — просто обновите страницу, вернётесь в текущий аккаунт.
 */
export function addAccount(): void {
  leaveSession();
}

/** Сервер недоступен или ещё просыпается (сеть/5xx/таймаут), а не «не авторизован». */
function serverUnreachable(e: unknown): boolean {
  const s = e instanceof ApiError ? e.status : 0;
  return s === 0 || s === 408 || s >= 500;
}

/** Сколько ждём пробуждения сервера, прежде чем честно сказать «недоступен». */
const WAKE_LIMIT_MS = 150_000;
let booting = false;

/**
 * Старт: пока бесплатный сервер просыпается, показываем экран пробуждения и ждём,
 * а не выкидываем на вход. Раньше ожидание было бесконечным — теперь через 2,5 мин
 * показываем экран «Сервер недоступен» с кнопкой повтора.
 */
export async function bootstrapSession(): Promise<void> {
  if (booting) return;
  booting = true;
  const started = Date.now();
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const { me } = await api.get<{ me: Me | null }>('/auth/session');
        if (me) enterSession(me);
        else useSession.getState().setMe(null);
        return;
      } catch (e) {
        if (!serverUnreachable(e)) {
          // Понятная ошибка (не «сервер спит») — показываем вход
          useSession.getState().setMe(null);
          return;
        }
        if (e instanceof ApiError && e.status >= 500) useSession.getState().setServerSeen();
        if (Date.now() - started > WAKE_LIMIT_MS) {
          useSession.getState().setOffline();
          return;
        }
        // Сервер просыпается — держим экран пробуждения и пробуем снова (с нарастающей паузой).
        // Заодно обновляем само приложение: пусть свежая версия встанет ВО ВРЕМЯ пробуждения.
        if (attempt === 0) void checkForAppUpdate();
        useSession.getState().setWaking(true);
        await new Promise((r) => setTimeout(r, Math.min(1500 + attempt * 500, 4000)));
      }
    }
  } finally {
    booting = false;
  }
}

/** Повтор с экрана «Сервер недоступен». */
export function retryBootstrap(): void {
  useSession.getState().setWaking(true);
  void bootstrapSession();
}

export async function logout(): Promise<void> {
  try {
    await api.post('/auth/logout');
  } finally {
    leaveSession();
  }
}

/** Выход по кнопке «Выйти»: сначала спрашиваем, чтобы не выйти случайным нажатием. */
export async function confirmLogout(): Promise<void> {
  const ok = await confirm({
    title: 'Выйти из аккаунта?',
    text: 'Чтобы войти снова, понадобятся код из письма или чата Sunnet и пароль.',
    confirmLabel: 'Выйти',
    danger: true,
  });
  if (ok) await logout();
}

// Один 401 ещё не значит «выйти»: сервер мог перезапуститься или проснуться.
// Прежде чем выходить, переспрашиваем — и выходим только если сеанс правда недействителен.
let verifying = false;
onUnauthorized(() => {
  if (useSession.getState().status !== 'authenticated' || verifying) return;
  verifying = true;
  void api
    .get<{ me: Me | null }>('/auth/session')
    .then(({ me }) => {
      if (me) return; // сеанс жив — ложная тревога (например, после пробуждения сервера)
      leaveSession();
      toast({ text: 'Сеанс завершён. Войдите снова', kind: 'error' });
    })
    .catch(() => {
      // Сервер недоступен — не выходим, просто сообщаем
      toast({ text: 'Сервер недоступен — переподключаемся…', kind: 'error' });
    })
    .finally(() => {
      verifying = false;
    });
});

sessionEvents.addEventListener('revoked', () => {
  leaveSession();
  toast({ text: 'Этот сеанс был завершён с другого устройства', kind: 'error' });
});
