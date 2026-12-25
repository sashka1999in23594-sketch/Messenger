/**
 * HTTP-клиент API. Cookie сеанса — httpOnly (JS её не видит), CSRF-токен берётся
 * из отдельной cookie и отправляется заголовком. Ошибки приводятся к ApiError
 * с машиночитаемым кодом.
 */
import { API_PREFIX, ERROR_MESSAGES, type ApiErrorBody, type ErrorCode, type MediaItem } from '@omni/shared';
import { environmentMark } from '../lib/environment';
import { solveProof } from '../lib/proof';
import { useUploads } from '../stores/uploads';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | 'NETWORK_ERROR',
    message: string,
    readonly fields?: Record<string, string>,
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const CSRF_COOKIE = 'omni_csrf';

function readCookie(name: string): string | undefined {
  return document.cookie
    .split('; ')
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();
export function onUnauthorized(fn: UnauthorizedListener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

let opener: (<T>(data: T) => Promise<T>) | null = null;
/** Модуль шифрования подключает сюда расшифровку ответов. */
export function setResponseOpener(fn: <T>(data: T) => Promise<T>): void {
  opener = fn;
}

async function refreshCsrf(): Promise<void> {
  await fetch(`${API_PREFIX}/auth/session`, { credentials: 'same-origin' });
}

async function toError(res: Response): Promise<ApiError> {
  let body: ApiErrorBody | null = null;
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    /* не JSON */
  }
  const code = body?.error?.code ?? 'INTERNAL_ERROR';
  return new ApiError(res.status, code, body?.error?.message ?? ERROR_MESSAGES[code as ErrorCode] ?? 'Ошибка', body?.error?.fields, body?.error?.retryAfter);
}

export async function request<T>(method: string, path: string, body?: unknown, retried = false, proof?: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') {
    if (!readCookie(CSRF_COOKIE)) await refreshCsrf();
    const token = readCookie(CSRF_COOKIE);
    if (token) headers['X-CSRF-Token'] = token;
  }
  if (proof) headers['X-Proof'] = proof;
  if (path === '/auth/session/rotate') headers['X-Env'] = await environmentMark().catch(() => '');
  let res: Response;
  try {
    res = await fetch(`${API_PREFIX}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Нет соединения с сервером');
  }
  if (!res.ok) {
    const err = await toError(res);
    // Токен CSRF устарел (например, после входа в другой вкладке) — обновляем и повторяем один раз
    if (err.code === 'CSRF_FAILED' && !retried) {
      await refreshCsrf();
      return request<T>(method, path, body, true, proof);
    }
    // Сервер просит решить задачу «я не робот» — решаем незаметно и повторяем
    if (err.code === 'PROOF_REQUIRED' && !proof) return request<T>(method, path, body, retried, await solveProof());
    if (err.status === 401 && !path.startsWith('/auth/')) unauthorizedListeners.forEach((fn) => fn());
    throw err;
  }
  if (res.status === 204) return undefined as T;
  const raw = await res.text();
  const data = JSON.parse(raw) as T;
  // В ответе есть зашифрованные сообщения — отдаём дальше уже открытыми
  return opener && raw.includes('"sealed":{') ? opener(data) : data;
}

/**
 * Надёжная отправка при закрытии страницы: fetch с keepalive живёт дольше вкладки.
 * Нужна, чтобы «положить трубку» и выйти из звонка, когда окно закрывают.
 */
export function beacon(path: string, body: unknown = {}): void {
  try {
    void fetch(`${API_PREFIX}${path}`, {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': readCookie(CSRF_COOKIE) ?? '' },
      body: JSON.stringify(body),
    });
  } catch {
    /* окно уже закрывается — ничего не поделать */
  }
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown = {}) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown = {}) => request<T>('PUT', path, body),
  del: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
};

export interface UploadOptions {
  width?: number;
  height?: number;
  duration?: number;
  posterId?: string;
  /** audio — голосовое (контейнер WebM/MP4 только со звуком); file — облако: любой файл, только на скачивание */
  as?: 'audio' | 'file';
  /** Не показывать анимацию загрузки (служебные мелкие файлы) */
  quiet?: boolean;
  /** Волна голосового (base64url, байты 0–255) */
  waveform?: string;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/** Загрузка файла с прогрессом (XMLHttpRequest — fetch пока не умеет прогресс отправки). */
/** Лимиты сервера по умолчанию (МБ) — проверяем заранее, чтобы не ждать обрыва на середине. */
const LIMIT_MB = { image: 15, video: 300, other: 50 };

export function uploadFile(file: Blob, filename: string, opts: UploadOptions = {}): Promise<MediaItem> {
  const type = file.type || '';
  const kind = type.startsWith('image/') ? 'image' : type.startsWith('video/') || type.startsWith('audio/') ? 'video' : 'other';
  const max = LIMIT_MB[kind];
  if (file.size > max * 1024 * 1024) {
    return Promise.reject(new ApiError(413, 'PAYLOAD_TOO_LARGE', `Файл больше ${max} МБ — такой загрузить нельзя`));
  }
  if (opts.quiet || opts.as === 'audio') return send(file, filename, opts);
  const fx = useUploads.getState();
  const job = fx.start(filename);
  return send(file, filename, {
    ...opts,
    onProgress: (p) => {
      fx.progress(job, p);
      opts.onProgress?.(p);
    },
  }).then(
    (m) => {
      fx.finish(job, true);
      return m;
    },
    (e: unknown) => {
      fx.finish(job, false);
      throw e;
    },
  );
}

function send(file: Blob, filename: string, opts: UploadOptions): Promise<MediaItem> {
  return new Promise((resolve, reject) => {
    const run = async () => {
      if (!readCookie(CSRF_COOKIE)) await refreshCsrf();
      const params = new URLSearchParams();
      if (opts.width) params.set('width', String(Math.round(opts.width)));
      if (opts.height) params.set('height', String(Math.round(opts.height)));
      if (opts.duration) params.set('duration', String(opts.duration));
      if (opts.posterId) params.set('posterId', opts.posterId);
      if (opts.as) params.set('as', opts.as);
      if (opts.waveform) params.set('waveform', opts.waveform);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_PREFIX}/media?${params.toString()}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-CSRF-Token', readCookie(CSRF_COOKIE) ?? '');
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
      };
      xhr.onload = () => {
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* ignore */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as MediaItem);
        else {
          const e = (body as ApiErrorBody | null)?.error;
          reject(new ApiError(xhr.status, e?.code ?? 'INTERNAL_ERROR', e?.message ?? 'Не удалось загрузить файл'));
        }
      };
      // Сервер мог отказать посреди передачи (размер, тип) — браузер видит это как обрыв.
      // Если ответ всё же пришёл, показываем его, а не «нет соединения».
      xhr.onerror = () =>
        reject(
          xhr.status
            ? new ApiError(xhr.status, 'INTERNAL_ERROR', 'Сервер не принял файл')
            : new ApiError(0, 'NETWORK_ERROR', navigator.onLine ? 'Связь оборвалась во время загрузки — попробуйте ещё раз' : 'Нет интернета'),
        );
      opts.signal?.addEventListener('abort', () => xhr.abort());
      const form = new FormData();
      form.append('file', file, filename);
      xhr.send(form);
    };
    run().catch(reject);
  });
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.retryAfter && (err.code === 'ACCOUNT_LOCKED' || err.code === 'RATE_LIMITED') && !err.message.includes('через')) {
      const min = Math.ceil(err.retryAfter / 60);
      return `${err.message}. Повторите через ${min} мин.`;
    }
    return err.message;
  }
  return 'Что-то пошло не так';
}
