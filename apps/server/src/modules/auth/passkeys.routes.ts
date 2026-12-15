import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { noStore, requestMeta, requireAuth, SESSION_COOKIE } from '../../http/request.js';
import { badRequest, forbidden, notFound, parse } from '../../lib/errors.js';

type Kind = 'register' | 'authenticate';
type CredentialRow = {
  id: string;
  user_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string;
};

const challengeInput = z.object({ challengeId: z.string().uuid(), response: z.object({ id: z.string().min(1).max(1024), rawId: z.string().min(1).max(1024), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) }).passthrough() });
const rate = { rateLimit: { max: 12, timeWindow: '5 minutes' } };

export async function passkeyRoutes(app: FastifyInstance): Promise<void> {
  const { config, services, db } = app.ctx;
  const expectedOrigin = new URL(config.publicOrigin).origin;
  const rpID = new URL(expectedOrigin).hostname;
  const allowedTransports = (value: string) => JSON.parse(value) as AuthenticatorTransportFuture[];
  const ttl = 5 * 60_000;

  function start(req: FastifyRequest, kind: Kind, challenge: string, userId: string | null) {
    const id = randomUUID();
    const now = Date.now();
    db.run('DELETE FROM passkey_challenges WHERE expires_at <= :now', { now });
    db.run(
      'INSERT INTO passkey_challenges (id, challenge, kind, device_id, user_id, expires_at) VALUES (:id, :challenge, :kind, :device, :user, :expires)',
      { id, challenge, kind, device: req.deviceId, user: userId, expires: now + ttl },
    );
    return id;
  }

  function consume(req: FastifyRequest, id: string, kind: Kind, userId: string | null): string {
    const result = db.get<{ challenge: string }>(
      `DELETE FROM passkey_challenges
       WHERE id = :id AND kind = :kind AND device_id = :device AND user_id IS :user AND expires_at > :now
       RETURNING challenge`,
      { id, kind, device: req.deviceId, user: userId, now: Date.now() },
    );
    if (!result) throw badRequest('Запрос устарел. Начните заново');
    return result.challenge;
  }

  function signIn(reply: FastifyReply, req: FastifyRequest, userId: string) {
    const user = services.usersRepo.byId(userId);
    if (!user || user.is_system || (user.blocked_until && user.blocked_until > Date.now()) || (user.locked_until && user.locked_until > Date.now())) throw forbidden('Вход недоступен');
    const session = services.auth.completeLogin(user, requestMeta(req));
    reply.setCookie(SESSION_COOKIE, session.token, {
      path: '/', httpOnly: true, sameSite: 'strict', secure: config.secureCookies,
      maxAge: Math.floor(config.sessionTtlMs / 1000),
    });
    app.issueCsrf(reply, session.sessionId);
    return { status: 'ok' as const, me: services.users.me(user.id) };
  }

  app.get('/me/passkeys', async (req, reply) => {
    noStore(reply);
    const { userId } = requireAuth(req);
    return {
      items: db.all(
        'SELECT id, label, created_at AS createdAt, last_used_at AS lastUsedAt FROM passkeys WHERE user_id = :user ORDER BY created_at DESC',
        { user: userId },
      ),
    };
  });

  app.post('/me/passkeys/options', { config: rate }, async (req, reply) => {
    noStore(reply);
    const { userId } = requireAuth(req);
    const { password } = parse(z.object({ password: z.string().min(1).max(256) }), req.body);
    const user = await services.auth.assertPassword(userId, password);
    if (user.is_system) throw forbidden('Служебному аккаунту ключи недоступны');
    const keys = db.all<CredentialRow>('SELECT * FROM passkeys WHERE user_id = :id', { id: userId });
    if (keys.length >= 12) throw badRequest('Можно добавить до 12 ключей доступа');
    const options = await generateRegistrationOptions({
      rpName: 'Sunnet', rpID, userName: user.username, userDisplayName: user.display_name,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      timeout: 60_000,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: keys.map((key) => ({ id: key.id, transports: allowedTransports(key.transports) })),
    });
    return { options, challengeId: start(req, 'register', options.challenge, userId) };
  });

  app.post('/me/passkeys/verify', { config: rate }, async (req, reply) => {
    noStore(reply);
    const { userId } = requireAuth(req);
    const { challengeId, response, label } = parse(challengeInput.extend({ label: z.string().trim().max(80).default('Ключ доступа') }), req.body);
    const expectedChallenge = consume(req, challengeId, 'register', userId);
    const result = await verifyRegistrationResponse({
      response: response as unknown as RegistrationResponseJSON, expectedChallenge, expectedOrigin, expectedRPID: rpID, requireUserVerification: true,
    }).catch(() => { throw badRequest('Не удалось проверить ключ доступа'); });
    if (!result.verified || !result.registrationInfo) throw badRequest('Не удалось проверить ключ доступа');
    const { credential } = result.registrationInfo;
    const added = db.run(
      `INSERT OR IGNORE INTO passkeys (id, user_id, label, public_key, counter, transports, created_at)
       SELECT :id, :user, :label, :public, :counter, :transports, :now
       WHERE (SELECT COUNT(*) FROM passkeys WHERE user_id = :user) < 12`,
      { id: credential.id, user: userId, label: label || 'Ключ доступа', public: credential.publicKey,
        counter: credential.counter, transports: JSON.stringify(credential.transports ?? []), now: Date.now() },
    );
    if (!added.changes) throw badRequest('Ключ уже добавлен или достигнут лимит ключей');
    return reply.code(201).send({ ok: true });
  });

  app.delete('/me/passkeys', { config: rate }, async (req, reply) => {
    noStore(reply);
    const { userId } = requireAuth(req);
    const { id, password } = parse(z.object({ id: z.string().min(1).max(1024), password: z.string().min(1).max(256) }), req.body);
    await services.auth.assertPassword(userId, password);
    if (!db.run('DELETE FROM passkeys WHERE id = :id AND user_id = :user', { id, user: userId }).changes) throw notFound('Ключ доступа не найден');
    return { ok: true };
  });

  app.post('/auth/passkeys/options', { config: rate }, async (req, reply) => {
    noStore(reply);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 60_000 });
    return { options, challengeId: start(req, 'authenticate', options.challenge, null) };
  });

  app.post('/auth/passkeys/verify', { config: rate }, async (req, reply) => {
    noStore(reply);
    const { challengeId, response } = parse(challengeInput, req.body);
    const expectedChallenge = consume(req, challengeId, 'authenticate', null);
    const credential = db.get<CredentialRow>('SELECT * FROM passkeys WHERE id = :id', { id: response.id });
    if (!credential) throw forbidden('Ключ доступа недоступен');
    const assertion = response as unknown as AuthenticationResponseJSON;
    const userHandle = Buffer.from(credential.user_id).toString('base64url');
    if (assertion.response?.userHandle !== userHandle) throw forbidden('Не удалось подтвердить ключ доступа');
    const result = await verifyAuthenticationResponse({
      response: assertion, expectedChallenge, expectedOrigin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: credential.id, publicKey: new Uint8Array(credential.public_key), counter: credential.counter, transports: allowedTransports(credential.transports) },
    }).catch(() => { throw forbidden('Не удалось подтвердить ключ доступа'); });
    if (!result.verified) throw forbidden('Не удалось подтвердить ключ доступа');
    const updated = db.run(
      'UPDATE passkeys SET counter = :counter, last_used_at = :now WHERE id = :id AND counter = :previous',
      { counter: result.authenticationInfo.newCounter, now: Date.now(), id: credential.id, previous: credential.counter },
    );
    if (!updated.changes) throw forbidden('Ключ был изменён. Повторите вход');
    return signIn(reply, req, credential.user_id);
  });
}
