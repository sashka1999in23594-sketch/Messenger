/** Перевод байтов в base64 и обратно, случайные байты, хэш. */
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export const encode = (s: string): Uint8Array<ArrayBuffer> => utf8.encode(s) as Uint8Array<ArrayBuffer>;
export const decode = (b: ArrayBuffer | Uint8Array): string => fromUtf8.decode(b);

export function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const randomBytes = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

export async function sha256(data: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encode(data) : data));
}
