/**
 * Решение задачи «я не робот» перед входом и регистрацией. Движения мыши и касания
 * оцениваются только здесь; серверу уходит одно число от 0 до 1.
 */
import { API_PREFIX } from '@omni/shared';

let points = 0;
let turns = 0;
let last: { x: number; y: number; dx: number; dy: number } | null = null;
function watch(e: PointerEvent) {
  if (!e.isTrusted) return;
  points++;
  if (e.pointerType !== 'mouse') return void (turns += 3);
  if (last) {
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    // Человек ведёт мышь по дуге с поправками; сценарий — по прямой или прыжком
    if (Math.abs(dx * last.dy - dy * last.dx) > 2) turns++;
    last = { x: e.clientX, y: e.clientY, dx, dy };
  } else last = { x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
}
if (typeof window !== 'undefined') {
  for (const type of ['pointermove', 'pointerdown'] as const) window.addEventListener(type, watch, { passive: true });
  window.addEventListener('keydown', (e) => e.isTrusted && (turns += 1), { passive: true });
}
export const humanScore = () => Math.min(1, Math.min(points, 40) / 80 + Math.min(turns, 12) / 24);

const SOLVER = `
const enc = new TextEncoder();
onmessage = async ({ data: { challenge, bits } }) => {
  const zero = (b) => { let n = 0; for (const x of b) { if (x === 0) { n += 8; continue; } return n + Math.clz32(x) - 24; } return n; };
  for (let from = 0; ; from += 512) {
    const tries = [];
    for (let i = 0; i < 512; i++) tries.push(crypto.subtle.digest('SHA-256', enc.encode(challenge + ':' + (from + i))));
    const done = await Promise.all(tries);
    const hit = done.findIndex((d) => zero(new Uint8Array(d)) >= bits);
    if (hit >= 0) return postMessage(from + hit);
  }
};`;

/** Заголовок X-Proof для одного запроса. */
export async function solveProof(): Promise<string> {
  const { challenge, bits } = (await (await fetch(`${API_PREFIX}/auth/proof?h=${humanScore().toFixed(2)}`)).json()) as { challenge: string; bits: number };
  const url = URL.createObjectURL(new Blob([SOLVER], { type: 'text/javascript' }));
  const worker = new Worker(url);
  try {
    const nonce = await new Promise<number>((resolve, reject) => {
      worker.onmessage = (e) => resolve(e.data as number);
      worker.onerror = () => reject(new Error('worker'));
      worker.postMessage({ challenge, bits });
    });
    return `${challenge}:${nonce}`;
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
}
