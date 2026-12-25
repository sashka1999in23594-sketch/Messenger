/**
 * Шифрование файлов кусками по 1 МБ (AES-256-GCM). У каждого файла свой случайный ключ,
 * он уезжает внутри зашифрованного сообщения. Номер куска — в IV, признак последнего — тоже:
 * переставить, вырезать или обрезать куски незаметно нельзя.
 */
import { b64, randomBytes, unb64 } from './bytes.js';

const CHUNK = 1024 * 1024;
const TAG = 16;
/** Первые байты: сервер видит «двоичный файл» и не пытается его обработать */
const MAGIC = new Uint8Array([0x53, 0x4e, 0x45, 0x32]);

const iv = (index: number, last: boolean) => {
  const v = new Uint8Array(12);
  v[0] = last ? 1 : 0;
  new DataView(v.buffer).setUint32(8, index);
  return v;
};

export async function sealFile(file: Blob): Promise<{ blob: Blob; key: string }> {
  const raw = randomBytes(32);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const parts: (ArrayBuffer | Uint8Array<ArrayBuffer>)[] = [MAGIC];
  const count = Math.max(1, Math.ceil(file.size / CHUNK));
  for (let i = 0; i < count; i++) {
    const piece = await file.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer();
    parts.push(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(i, i === count - 1) }, key, piece));
  }
  return { blob: new Blob(parts, { type: 'application/octet-stream' }), key: b64(raw) };
}

export async function openFile(sealed: Blob, rawKey: string, mime: string): Promise<Blob> {
  const head = new Uint8Array(await sealed.slice(0, MAGIC.length).arrayBuffer());
  if (head.length !== MAGIC.length || head.some((v, i) => v !== MAGIC[i])) throw new Error('Это не зашифрованный файл');
  const key = await crypto.subtle.importKey('raw', unb64(rawKey), 'AES-GCM', false, ['decrypt']);
  const step = CHUNK + TAG;
  const count = Math.max(1, Math.ceil((sealed.size - MAGIC.length) / step));
  const parts: ArrayBuffer[] = [];
  for (let i = 0; i < count; i++) {
    const from = MAGIC.length + i * step;
    const piece = await sealed.slice(from, from + step).arrayBuffer();
    parts.push(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv(i, i === count - 1) }, key, piece));
  }
  return new Blob(parts, { type: mime });
}
