import type { FastifyInstance } from 'fastify';
import { AppError } from '../lib/errors.js';
import { deriveKey, hmac } from '../lib/crypto.js';
import { ErrorCode } from '@omni/shared';

const WINDOW_MS = 60_000;
const BURST_MS = 1000;
const EXEMPT = new Set([
  '/api/v1/bridge/whatsapp/webhook',
  '/api/v1/connect/heartbeat',
  '/api/v1/studio/payments/yookassa',
  // Передача истории на своё новое устройство: пачками, со своим лимитом
  '/api/v1/e2ee/history',
]);

/** A durable short request history. IP and device identifiers are stored only as keyed digests. */
export function registerWriteBudget(app: FastifyInstance): void {
  const { config, db } = app.ctx;
  const key = deriveKey(config.secret, 'write-budget');
  let nextCleanup = 0;

  app.addHook('preHandler', async (req) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return;
    const route = req.routeOptions.url ?? '';
    if (!route.startsWith('/api/v1/') || EXEMPT.has(route) || route.endsWith('/view') || route.endsWith('/read') || route.endsWith('/viewers')) return;
    const now = Date.now();
    const subjects: [string, number, number][] = req.auth
      ? [[`user:${req.auth.userId}`, 5, 50]]
      : [[`device:${req.ip}:${req.deviceId}`, 5, 50], [`ip:${req.ip}`, 12, 100]];

    const result = db.tx(() => {
      if (now >= nextCleanup) {
        db.run('DELETE FROM write_budgets WHERE expires_at <= :now', { now });
        nextCleanup = now + WINDOW_MS;
      }
      let retryAfter = 0;
      for (const [subject, burst, sustained] of subjects) {
        const id = hmac(key, subject);
        const row = db.get<{ times: string; strikes: number; blocked_until: number }>('SELECT times, strikes, blocked_until FROM write_budgets WHERE id = :id AND expires_at > :now', { id, now });
        const history = (row ? JSON.parse(row.times) as number[] : []).filter((time) => time > now - WINDOW_MS);
        const burstTimes = history.filter((time) => time > now - BURST_MS);
        if (row && row.blocked_until > now) {
          retryAfter = Math.max(retryAfter, row.blocked_until - now);
          continue;
        }
        const wait = history.length >= sustained
          ? history[0]! + WINDOW_MS - now
          : burstTimes.length >= burst ? burstTimes[0]! + BURST_MS - now : 0;
        const strikes = wait ? (history.length ? row?.strikes ?? 0 : 0) + 1 : Math.max(0, (row?.strikes ?? 0) - 1);
        const blockedUntil = strikes >= 4 ? now + WINDOW_MS : 0;
        if (wait) retryAfter = Math.max(retryAfter, wait, blockedUntil - now);
        else history.push(now);
        db.run(
          `INSERT INTO write_budgets (id, times, strikes, blocked_until, expires_at) VALUES (:id, :times, :strikes, :blocked, :expires)
           ON CONFLICT (id) DO UPDATE SET times = excluded.times, strikes = excluded.strikes,
             blocked_until = excluded.blocked_until, expires_at = excluded.expires_at`,
          { id, times: JSON.stringify(history), strikes, blocked: blockedUntil, expires: now + WINDOW_MS },
        );
        if (blockedUntil) req.log.warn({ route, authenticated: !!req.auth, budget: id.slice(0, 12) }, 'write rate limit cooldown');
      }
      return retryAfter;
    });
    if (result > 0) throw new AppError(429, ErrorCode.RateLimited, undefined, undefined, Math.ceil(result / 1000));
  });
}
