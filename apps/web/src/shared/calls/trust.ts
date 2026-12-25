/**
 * Проверка собеседника до передачи звука и видео. WebRTC шифрует поток ключами DTLS, а их
 * отпечатки лежат в описании соединения (SDP), которое идёт через сервер. Чтобы сервер не мог
 * подставить свои, каждое описание подписано ключом личности устройства. Нет верной подписи —
 * соединение не создаётся.
 */
import { deviceIdOf, verifyAction } from '@omni/crypto';
import type { CallProof, E2eeDevice } from '@omni/shared';
import { api } from '../api/client';
import { signAction } from '../crypto/signal';

const FRESH_MS = 5 * 60_000;

/** Все отпечатки сертификатов в описании — одной строкой, без повторов. */
export const fingerprintsOf = (sdp: string): string =>
  [...new Set([...sdp.matchAll(/^a=fingerprint:(\S+ \S+)/gm)].map((m) => m[1]!.toLowerCase()))].sort().join(',');

const action = (roomId: string, to: string, sdp: string) => `call|${roomId}|${to}|${fingerprintsOf(sdp)}`;

export const signDescription = (roomId: string, to: string, sdp: string): Promise<CallProof> => signAction(action(roomId, to, sdp));

const known = new Map<string, E2eeDevice[]>();
async function devicesOf(roomId: string, userId: string, again: boolean): Promise<E2eeDevice[]> {
  const key = `${roomId}:${userId}`;
  if (again || !known.has(key)) known.set(key, (await api.get<{ items: E2eeDevice[] }>(`/calls/rooms/${roomId}/devices/${userId}`)).items);
  return known.get(key)!;
}

export async function descriptionIsTrusted(roomId: string, from: string, me: string, sdp: string, proof: CallProof | undefined): Promise<boolean> {
  if (!proof || !fingerprintsOf(sdp) || Math.abs(Date.now() - proof.at) > FRESH_MS) return false;
  const find = (list: E2eeDevice[]) => list.find((d) => d.deviceId === proof.deviceId);
  const device = find(await devicesOf(roomId, from, false)) ?? find(await devicesOf(roomId, from, true));
  // Номер устройства сам удостоверяет пару «человек + ключ» — подменить ключ у известного номера нельзя
  if (!device || (await deviceIdOf(from, device.identityKey)) !== device.deviceId) return false;
  return verifyAction(from, device.identityKey, `${action(roomId, me, sdp)}|${proof.at}`, proof.signature);
}

const EMOJI = '🐶🐱🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🦆🦉🐺🐴🦄🐝🦋🐌🐞🐢🐙🦀🐬🐳🦈🐘🦒🍎🍊🍋🍉🍇🍓🍒🥝🍅🥕🌽🍄🌰🍞🧀🍕🍩🍪🎂🍯⚽🏀🎸🎺🚗🚀⛵🏔🌈⭐🔔🔑';
const SIGNS = [...EMOJI].slice(0, 64);

/** Пять картинок, одинаковых у обоих, — их сравнивают голосом. */
export async function callCode(a: string, b: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode([fingerprintsOf(a), fingerprintsOf(b)].sort().join('|'))));
  return [0, 1, 2, 3, 4].map((i) => SIGNS[h[i]! % SIGNS.length]).join(' ');
}
