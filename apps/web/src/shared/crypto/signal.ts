/**
 * Сквозное шифрование в приложении: ключи этого устройства, расшифровка всего, что приходит
 * с сервера, и единая отправка сообщений. Интерфейс работает с обычными сообщениями
 * и не знает о шифротексте.
 */
import { E2eeEngine, LockError, openFile, safetyNumber, sealFile } from '@omni/crypto';
import type { ChatSummary, E2eeBundle, E2eeDevice, MediaItem, Message, PollInput, ScheduledMessage, SealedMessage, SealedPayload } from '@omni/shared';
import { api, ApiError, setResponseOpener, uploadFile, type UploadOptions } from '../api/client';
import { qk, queryClient } from '../api/query';
import { useSession } from '../stores/session';
import { Vault } from './vault';

/** Вложение внутри зашифрованного сообщения: ключ файла и всё, что о нём нужно знать */
type SealedMedia = Omit<MediaItem, 'url'> & { seal: string };

/** Содержимое сообщения — видно только устройствам участников */
interface Body {
  v: 2;
  text?: string;
  kind?: 'voice' | 'round';
  media?: SealedMedia[];
  poll?: { question: string; options: string[] };
  fwd?: { chatId: string | null; senderName: string };
}

export const canEncrypt = () => typeof crypto !== 'undefined' && !!crypto.subtle && typeof indexedDB !== 'undefined';

// ─── Устройство ───

let current: { userId: string; vault: Vault; engine: E2eeEngine; ready: Promise<string> } | null = null;

function engineFor(userId: string) {
  if (current?.userId === userId) return current;
  const vault = new Vault(`sunnet-keys-${userId}`);
  const engine = new E2eeEngine(userId, vault, {
    register: (r) => api.put('/e2ee/device', r),
    bundles: (chatId, known) => api.post<{ devices: E2eeDevice[]; bundles: E2eeBundle[] }>(`/e2ee/chats/${chatId}/bundles`, { known }),
  });
  current = { userId, vault, engine, ready: Promise.resolve('') };
  current.ready = publish(current);
  current.ready.catch(() => undefined);
  return current;
}

async function publish(c: { vault: Vault; engine: E2eeEngine; userId: string }): Promise<string> {
  try {
    return await c.engine.start();
  } catch (e) {
    // Устройство отозвали в настройках — заводим новые ключи; ключи прочитанных сообщений остаются
    if (!(e instanceof ApiError) || e.status !== 409) throw e;
    for (const p of ['identity', 'session:', 'prekey:', 'signed']) for (const n of await c.vault.names(p)) await c.vault.del(n);
    c.engine.reset();
    return c.engine.start();
  }
}

function mine() {
  const id = useSession.getState().me?.id;
  if (!id || !canEncrypt()) return null;
  return engineFor(id);
}

/** Опубликовать ключи устройства — при входе в аккаунт. Не вышло (нет связи) — повторим при первой отправке. */
export function startE2ee(): void {
  mine();
}

async function ready() {
  const c = mine();
  if (!c) throw new Error('Шифрование работает только по HTTPS: откройте сайт по защищённому адресу');
  await c.ready.catch(async () => {
    c.ready = publish(c);
    await c.ready;
  });
  return c.engine;
}

// ─── Чтение ───

type Openable = (Message | (Message['replyTo'] & object) | ScheduledMessage) & { sealed?: SealedMessage | null; lock?: Message['lock'] };

function apply(target: Openable, body: Body): void {
  target.text = body.text ?? null;
  target.kind = body.poll ? 'poll' : (body.kind ?? (body.media?.length ? 'media' : 'text'));
  if ('media' in target && body.media) {
    const urls = new Map(target.media.map((m) => [m.id, m.url]));
    target.media = body.media.filter((m) => urls.has(m.id)).map((m) => ({ ...m, url: urls.get(m.id)! }));
  }
  if (body.poll) {
    target.text ??= body.poll.question;
    if ('poll' in target && target.poll) {
      target.poll.question = body.poll.question;
      target.poll.options.forEach((o, i) => (o.text = body.poll!.options[i] ?? o.text));
    }
  }
  if ('forwardedFrom' in target && body.fwd) target.forwardedFrom = body.fwd;
}

async function openOne(engine: E2eeEngine, target: Openable): Promise<void> {
  const sealed = target.sealed!;
  try {
    apply(target, await engine.open<Body>(sealed, 'sendAt' in target ? undefined : target.id));
  } catch (e) {
    target.lock = e instanceof LockError ? e.reason : 'broken';
    target.kind = 'encrypted';
    target.text = null;
    if ('media' in target) target.media = [];
  }
  // Шифротекст больше не нужен; iv — имя ключа, по нему история передаётся на новое устройство
  target.sealed = { ...sealed, ciphertext: '', keys: [] };
}

/** Находит в ответе сервера зашифрованные сообщения и заменяет их содержимым. */
export async function openDeep<T>(value: T): Promise<T> {
  const found: Openable[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const s = (v as Openable).sealed;
    if (s && s.v === 2 && s.ciphertext) found.push(v as Openable);
    for (const x of Object.values(v)) if (x && typeof x === 'object' && x !== s) walk(x);
  };
  walk(value);
  const c = found.length ? mine() : null;
  if (c) await Promise.all(found.map((t) => openOne(c.engine, t)));
  return value;
}
setResponseOpener(openDeep);

// ─── Отправка ───

export interface Outgoing {
  clientId: string;
  text?: string;
  media?: MediaItem[];
  kind?: 'voice' | 'round';
  poll?: PollInput;
  replyToId?: string;
  silent?: boolean;
  fwd?: Body['fwd'];
}

async function isE2ee(chatId: string): Promise<boolean> {
  const known = queryClient.getQueryData<ChatSummary>(qk.chat(chatId)) ?? (await api.get<ChatSummary>(`/chats/${chatId}`));
  return known.e2ee;
}

const bodyOf = (o: Pick<Outgoing, 'text' | 'media' | 'kind' | 'poll' | 'fwd'>): Body => ({
  v: 2,
  ...(o.text ? { text: o.text } : {}),
  ...(o.kind ? { kind: o.kind } : {}),
  ...(o.media?.length
    ? {
        media: o.media.map(({ url: _url, ...m }) => {
          if (!m.seal) throw new Error('Вложение не зашифровано');
          return m as SealedMedia;
        }),
      }
    : {}),
  ...(o.poll ? { poll: { question: o.poll.question, options: o.poll.options } } : {}),
  ...(o.fwd ? { fwd: o.fwd } : {}),
});

/** Шифрует и отправляет; если у участников тем временем сменились устройства — шифрует заново. */
async function sealed<T>(chatId: string, body: Body, post: (s: SealedPayload) => Promise<T>): Promise<T> {
  const engine = await ready();
  for (let attempt = 1; ; attempt++) {
    try {
      return await post(await engine.seal(chatId, body));
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'DEVICES_CHANGED' || attempt >= 4) throw e;
      engine.forgetDevices(chatId);
    }
  }
}

/** Единственный путь отправки сообщения в любой чат. */
export async function sendMessage(chatId: string, o: Outgoing): Promise<Message> {
  const path = `/chats/${chatId}/messages`;
  const common = { clientId: o.clientId, mediaIds: (o.media ?? []).map((m) => m.id), replyToId: o.replyToId, silent: o.silent || undefined };
  if (!(await isE2ee(chatId))) return api.post<Message>(path, { ...common, text: o.text || undefined, kind: o.kind, poll: o.poll });
  // Серверу достаются только номера вариантов — чтобы считать голоса
  const poll = o.poll && { ...o.poll, question: '·', options: o.poll.options.map((_, i) => String(i + 1)) };
  return sealed(chatId, bodyOf(o), (s) => api.post<Message>(path, { ...common, poll, sealed: s }));
}

export async function editMessage(chatId: string, msg: Message, text: string): Promise<Message> {
  const path = `/chats/${chatId}/messages/${msg.id}`;
  if (!(await isE2ee(chatId))) return api.patch<Message>(path, { text });
  return sealed(chatId, bodyOf({ text, media: msg.media, fwd: msg.forwardedFrom ?? undefined }), (s) => api.patch<Message>(path, { sealed: s }));
}

export async function scheduleMessage(chatId: string, o: Omit<Outgoing, 'clientId'>, sendAt: Date): Promise<void> {
  const path = `/chats/${chatId}/scheduled`;
  const common = { mediaIds: (o.media ?? []).map((m) => m.id), replyToId: o.replyToId, silent: !!o.silent, sendAt: sendAt.toISOString() };
  if (!(await isE2ee(chatId))) await api.post(path, { ...common, text: o.text || undefined });
  else await sealed(chatId, bodyOf(o), (s) => api.post(path, { ...common, sealed: s }));
}

// ─── Файлы ───

const opened = new Map<string, Promise<string>>();

/** Ссылка на расшифрованный файл (живёт до закрытия вкладки). */
export function openMedia(m: MediaItem): Promise<string> {
  if (!m.seal) return Promise.resolve(m.url);
  let job = opened.get(m.id);
  if (!job) {
    job = fetch(m.url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('Файл недоступен'))))
      .then((b) => openFile(b, m.seal!, m.mime))
      .then((b) => URL.createObjectURL(b));
    opened.set(m.id, job);
    job.catch(() => opened.delete(m.id));
  }
  return job;
}

export const mediaBlob = async (m: MediaItem): Promise<Blob> => (await fetch(await openMedia(m))).blob();

export type MediaMeta = Partial<Pick<MediaItem, 'kind' | 'width' | 'height' | 'durationSec' | 'posterUrl' | 'waveform'>>;

/** Шифрует файл на устройстве и загружает; серверу неизвестны ни имя, ни тип. */
export async function uploadSealed(file: Blob, name: string, meta: MediaMeta, opts: Pick<UploadOptions, 'onProgress' | 'signal' | 'quiet'> = {}): Promise<MediaItem> {
  const { blob, key } = await sealFile(file);
  const stored = await uploadFile(blob, 'file', { ...opts, as: 'file' });
  opened.set(stored.id, Promise.resolve(URL.createObjectURL(file)));
  return {
    id: stored.id,
    url: stored.url,
    kind: meta.kind ?? 'file',
    mime: file.type || 'application/octet-stream',
    size: file.size,
    width: meta.width ?? null,
    height: meta.height ?? null,
    durationSec: meta.durationSec ?? null,
    posterUrl: meta.posterUrl ?? null,
    name,
    waveform: meta.waveform ?? null,
    seal: key,
  };
}

/** Пересылка: расшифровать здесь и зашифровать для другого чата (или наоборот — из канала в личный). */
export async function forwardMessage(from: ChatSummary, msg: Message, toChatIds: string[], clientId: () => string): Promise<void> {
  const fwd = msg.forwardedFrom ?? { chatId: from.type === 'channel' ? from.id : null, senderName: from.type === 'channel' ? from.title : (msg.sender?.displayName ?? '') };
  for (const chatId of toChatIds) {
    const target = await isE2ee(chatId);
    if (!target && !from.e2ee) {
      await api.post(`/chats/${from.id}/messages/${msg.id}/forward`, { toChatIds: [chatId] });
      continue;
    }
    const media: MediaItem[] = [];
    for (const m of msg.media) {
      const blob = await mediaBlob(m);
      media.push(
        target
          ? await uploadSealed(new Blob([blob], { type: m.mime }), m.name ?? 'file', { ...m, posterUrl: await dataUrl(m.posterUrl) }, { quiet: true })
          : await uploadFile(blob, m.name ?? 'file', { width: m.width ?? undefined, height: m.height ?? undefined, duration: m.durationSec ?? undefined, quiet: true, as: m.kind === 'audio' ? 'audio' : m.kind === 'file' ? 'file' : undefined }),
      );
    }
    await sendMessage(chatId, { clientId: clientId(), text: msg.text ?? undefined, media, kind: msg.kind === 'voice' || msg.kind === 'round' ? msg.kind : undefined, fwd });
  }
}

/** Обложка едет внутри сообщения, поэтому маленькая: до ~18 КБ. */
export async function dataUrl(src: string | null | Blob): Promise<string | null> {
  if (!src) return null;
  if (typeof src === 'string' && src.startsWith('data:')) return src;
  try {
    const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src;
    const bmp = await createImageBitmap(blob);
    for (const side of [360, 240, 160]) {
      const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bmp.width * k));
      canvas.height = Math.max(1, Math.round(bmp.height * k));
      canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/jpeg', 0.6);
      if (url.length < 24_000) return url;
    }
  } catch {
    /* без обложки */
  }
  return null;
}

// ─── Поиск и вложения: сервер их не видит, смотрим сами ───

async function scan(chatId: string, take: (m: Message) => boolean, limit: number, pages: number): Promise<Message[]> {
  const out: Message[] = [];
  let before: number | undefined;
  for (let i = 0; i < pages && out.length < limit; i++) {
    const page = await api.get<{ items: Message[]; hasMore: boolean }>(`/chats/${chatId}/messages?limit=100${before ? `&before=${before}` : ''}`);
    out.push(...page.items.filter(take).reverse());
    if (!page.hasMore || !page.items[0]) break;
    before = page.items[0].seq;
  }
  return out.slice(0, limit);
}

export async function searchMessages(chatId: string, q: string): Promise<Message[]> {
  if (!(await isE2ee(chatId))) return (await api.get<{ items: Message[] }>(`/chats/${chatId}/search?q=${encodeURIComponent(q)}`)).items;
  const needle = q.toLowerCase();
  return scan(chatId, (m) => m.kind !== 'system' && !!m.text?.toLowerCase().includes(needle), 50, 30);
}

export async function chatMedia(chatId: string): Promise<MediaItem[]> {
  if (!(await isE2ee(chatId))) return (await api.get<{ items: { media: MediaItem }[] }>(`/chats/${chatId}/media?limit=60`)).items.map((i) => i.media);
  return (await scan(chatId, (m) => m.media.length > 0, 60, 10)).flatMap((m) => m.media);
}

// ─── Проверка ключей и передача истории ───

export async function chatSafety(chatId: string): Promise<{ code: string; devices: E2eeDevice[] }> {
  const { items } = await api.get<{ items: E2eeDevice[] }>(`/e2ee/chats/${chatId}/devices`);
  return { code: await safetyNumber(items), devices: items };
}

export type OwnDevice = E2eeDevice & { label: string; lastSeenAt: string };
export const ownDevices = async (): Promise<{ items: OwnDevice[]; current: string }> => {
  const engine = await ready();
  const { items } = await api.get<{ items: OwnDevice[] }>('/e2ee/devices');
  return { items, current: (await engine.identity()).deviceId };
};

/** Передаёт другому своему устройству ключи сообщений, которые есть здесь. */
export async function shareHistory(device: OwnDevice, onProgress: (done: number) => void): Promise<number> {
  const engine = await ready();
  const me = await engine.identity();
  const bundle = (await engine.hasSession(device.deviceId)) ? null : await api.post<E2eeBundle>(`/e2ee/devices/${device.deviceId}/bundle`);
  let total = 0;
  let cursor: string | null = null;
  let first = bundle;
  do {
    const page: { items: ChatSummary[]; nextCursor: string | null } = await api.get(`/chats?limit=60${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const chat of page.items.filter((c) => c.e2ee)) {
      const list = await scan(chat.id, (m) => !!m.sealed && !m.lock, 2000, 20);
      for (let i = 0; i < list.length; i += 100) {
        const items = await engine.shareWith(first, device.deviceId, list.slice(i, i + 100).map((m) => ({ messageId: m.id, iv: m.sealed!.iv })));
        first = null;
        if (items.length) total += (await api.post<{ shared: number }>('/e2ee/history', { deviceId: device.deviceId, fromDeviceId: me.deviceId, items })).shared;
        onProgress(total);
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  return total;
}

/** Подпись действия аккаунта ключом этого устройства (смена ника). */
export async function signAction(action: string): Promise<{ deviceId: string; signature: string; at: number }> {
  const at = Date.now();
  return { ...(await (await ready()).signAction(`${action}|${at}`)), at };
}
