/**
 * Доказательство работы на входе, регистрации и отправке кодов: браузер решает небольшую
 * задачу (доли секунды), а перебору тысяч аккаунтов она обходится в тысячи раз дороже.
 * Сложность растёт для адресов с недавними неудачами и для сценариев без признаков человека.
 * Замена капче без сторонних сервисов и слежки: движения мыши оцениваются на устройстве,
 * сюда приходит только общий балл.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ErrorCode } from '@omni/shared';
import { deriveKey, hmac, randomToken, safeEqual, sha256 } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';

const TTL_MS = 5 * 60_000;
const BASE_BITS = 14;
const MAX_BITS = 20;
const HOUR = 3_600_000;

/** Действия, которые дорого обходятся при переборе */
const GUARDED = new Set(['/api/v1/auth/flow/start', '/api/v1/auth/flow/resend', '/api/v1/auth/flow/forgot', '/api/v1/auth/signup/start', '/api/v1/auth/signup/resend']);

export function leadingZeroBits(hex: string): number {
  let bits = 0;
  for (const c of hex) {
    const n = parseInt(c, 16);
    if (n === 0) {
      bits += 4;
      continue;
    }
    return bits + Math.clz32(n) - 28;
  }
  return bits;
}

export function registerProof(app: FastifyInstance): void {
  const { config, db } = app.ctx;
  const key = deriveKey(config.secret, 'proof-of-work');

  /** Сколько раз с адреса недавно начинали вход и регистрацию — чем больше, тем сложнее задача */
  const spentRecently = (ip: string) =>
    db.value<number>('SELECT COUNT(*) FROM proof_spent WHERE ip = :ip AND spent_at > :since', { ip: hmac(key, `ip:${ip}`), since: Date.now() - HOUR }) ?? 0;

  app.get('/api/v1/auth/proof', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    void reply.header('Cache-Control', 'no-store');
    const human = Number((req.query as { h?: string }).h ?? 0);
    const suspicious = !(human >= 0.3);
    const bits = Math.min(MAX_BITS, BASE_BITS + (suspicious ? 2 : 0) + Math.floor(spentRecently(req.ip) / 5));
    const body = `${Date.now() + TTL_MS}.${bits}.${randomToken(12)}`;
    return { challenge: `${body}.${hmac(key, `${req.ip}|${body}`).slice(0, 32)}`, bits };
  });

  const check = (req: FastifyRequest): boolean => {
    const header = String(req.headers['x-proof'] ?? '');
    const at = header.lastIndexOf(':');
    const challenge = header.slice(0, at);
    const nonce = header.slice(at + 1);
    const [exp, bits, random, sig, extra] = challenge.split('.');
    if (at < 0 || !exp || !bits || !random || !sig || extra !== undefined || header.length > 200 || !/^\d{1,12}$/.test(nonce)) return false;
    if (!safeEqual(hmac(key, `${req.ip}|${exp}.${bits}.${random}`).slice(0, 32), sig) || Number(exp) < Date.now()) return false;
    if (leadingZeroBits(sha256(`${challenge}:${nonce}`)) < Number(bits)) return false;
    // Каждое решение действует один раз
    db.run('DELETE FROM proof_spent WHERE spent_at < :old', { old: Date.now() - HOUR });
    return db.run('INSERT OR IGNORE INTO proof_spent (id, ip, spent_at) VALUES (:id, :ip, :now)', { id: sha256(challenge), ip: hmac(key, `ip:${req.ip}`), now: Date.now() }).changes > 0;
  };

  // Сбой базы или разбора — исключение, то есть отказ, а не пропуск
  app.addHook('preHandler', async (req) => {
    if (req.method !== 'POST' || !GUARDED.has(req.routeOptions.url ?? '')) return;
    if (!check(req)) throw new AppError(428, ErrorCode.ProofRequired, 'Не удалось подтвердить, что вы не робот. Попробуйте ещё раз');
  });
}
