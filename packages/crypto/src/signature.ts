/** Подписи ключом личности устройства (XEdDSA поверх Curve25519 — как в Signal). */
import { Curve25519Wrapper } from '@privacyresearch/curve25519-typescript';
import { b64, encode, sha256, unb64 } from './bytes.js';

/** Ключ личности передаётся с байтом типа 0x05 впереди */
function rawKey(identityKey: string): ArrayBuffer | null {
  const k = unb64(identityKey);
  return k.length === 33 && k[0] === 5 ? k.slice(1).buffer : null;
}

export async function sign(privKey: ArrayBuffer, message: string): Promise<string> {
  const curve = await Curve25519Wrapper.create();
  return b64(curve.sign(privKey, encode(message).buffer));
}

export async function verify(identityKey: string, message: string, signature: string): Promise<boolean> {
  try {
    const key = rawKey(identityKey);
    const sig = unb64(signature);
    if (!key || sig.length !== 64) return false;
    const curve = await Curve25519Wrapper.create();
    // Именно signatureIsValid: у соседнего verify() смысл обратный (true — «подпись неверна»)
    return curve.signatureIsValid(key, encode(message).buffer, sig.buffer);
  } catch {
    return false;
  }
}

/**
 * Идентификатор устройства — отпечаток ключа личности и владельца. Поэтому сервер не может
 * ни подменить ключ известного устройства, ни приписать устройство другому человеку.
 */
export async function deviceIdOf(userId: string, identityKey: string): Promise<string> {
  const hash = await sha256(`sunnet-device-v1|${userId}|${identityKey}`);
  return `d_${b64(hash).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 32)}`;
}

/** Код безопасности чата: одинаков у всех участников, пока никто не подменил ключи. 12 групп по 5 цифр. */
export async function safetyNumber(devices: { userId: string; identityKey: string }[]): Promise<string> {
  let h = await sha256(['sunnet-safety-v1', ...devices.map((d) => `${d.userId}|${d.identityKey}`).sort()].join('\n'));
  // Растягивание: подобрать ключ с похожим кодом становится в тысячи раз дороже
  for (let i = 0; i < 2000; i++) h = await sha256(h);
  const wide = new Uint8Array([...h, ...(await sha256(h))]);
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = (n * 256 + wide[i * 5 + j]!) % 100000;
    groups.push(String(n).padStart(5, '0'));
  }
  return groups.join(' ');
}
