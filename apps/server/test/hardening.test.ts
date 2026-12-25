import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { E2eeEngine } from '@omni/crypto';
import { leadingZeroBits } from '../src/http/proof.js';
import { ApiKeyServer, MemoryStore } from './e2ee.helpers.js';
import { Client, createTestApp, registerUser } from './helpers.js';

const PASS = 'correct-horse-battery-staple';
const MARK = ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc', 'dddddddddd'];

describe('Сеансы и перебор', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await createTestApp({ E2EE: 'on' });
  });
  afterAll(() => app.close());

  it('пять ошибок закрывают вход по паролю на 15 минут, владельца предупреждают', async () => {
    const { client, user } = await registerUser(app);
    const thief = new Client(app);
    const fail = () => thief.post('/auth/login', { username: user.username, password: 'wrong-password-1' });
    for (let i = 0; i < 3; i++) expect((await fail()).status).toBe(401);
    // После третьей ошибки — короткая пауза
    const paused = await fail();
    expect(paused.status).toBe(429);
    expect(paused.body.error.retryAfter).toBeLessThanOrEqual(5);
    for (let i = 0; i < 2; i++) {
      app.ctx.db.run('UPDATE users SET locked_until = NULL WHERE id = :id', { id: user.id });
      await fail();
    }
    const locked = await thief.post('/auth/login', { username: user.username, password: PASS });
    expect(locked.status).toBe(429);
    expect(locked.body.error.retryAfter).toBeGreaterThan(14 * 60);
    expect(JSON.stringify((await client.get('/notifications')).body)).toContain('неверный пароль');
  });

  it('старый токен после смены: минуту ещё принимается, потом это кража — сеанс закрыт', async () => {
    const { client, user } = await registerUser(app);
    const old = client.cookies.get('omni_sid')!;
    expect((await client.post('/auth/session/rotate')).status).toBe(200);
    const fresh = client.cookies.get('omni_sid')!;
    expect(fresh).not.toBe(old);
    expect((await client.get('/auth/session')).body.me.id).toBe(user.id);
    client.cookies.set('omni_sid', old);
    expect((await client.get('/auth/session')).body.me?.id).toBe(user.id);
    app.ctx.db.run('UPDATE sessions SET rotated_at = rotated_at - 61000 WHERE user_id = :u', { u: user.id });
    expect((await client.get('/auth/session')).body.me).toBeNull();
    client.cookies.set('omni_sid', fresh);
    expect((await client.get('/auth/session')).body.me).toBeNull();
  });

  it('ответ на смену потерялся в сети — вход не теряется', async () => {
    const { client, user } = await registerUser(app);
    const old = client.cookies.get('omni_sid')!;
    await client.post('/auth/session/rotate');
    client.cookies.set('omni_sid', old);
    expect((await client.get('/auth/session')).body.me.id).toBe(user.id);
    expect((await client.post('/auth/session/rotate')).status).toBe(200);
    expect((await client.get('/auth/session')).body.me.id).toBe(user.id);
  });

  it('cookie на другом компьютере: отпечаток среды не совпал — сеанс закрыт', async () => {
    const { client } = await registerUser(app);
    const rotate = (mark: string[]) => client.request('POST', '/api/v1/auth/session/rotate', {}, { 'x-env': mark.join('.') });
    expect((await rotate(MARK)).status).toBe(200);
    // Обновился браузер или драйвер — две части из четырёх на месте
    expect((await rotate(['1111111111', '2222222222', MARK[2]!, MARK[3]!])).status).toBe(200);
    expect((await rotate(['9999999999', '8888888888', '7777777777', MARK[3]!])).status).toBe(401);
    expect((await client.get('/auth/session')).body.me).toBeNull();
  });

  it('смена @имени: без подписи устройства — отказ; занятое имя получает цифры', async () => {
    const { client, user } = await registerUser(app);
    const other = await registerUser(app, 'taken_name');
    expect((await client.post('/security/username', { username: 'fresh_name_1', password: PASS })).status).toBe(403);
    const e = new E2eeEngine(user.id, new MemoryStore(), new ApiKeyServer(client));
    await e.start();
    const change = async (username: string, signed = username) => {
      const at = Date.now();
      return client.post('/security/username', { username, password: PASS, proof: { ...(await e.signAction(`username|${signed}|${at}`)), at } });
    };
    expect((await change('fresh_name_1', 'another')).status).toBe(403);
    expect((await change('fresh_name_1')).body.username).toBe('fresh_name_1');
    const taken = await change('taken_name');
    expect(taken.body.username).toMatch(/^taken_name\d{2,}$/);
    expect((await other.client.get('/auth/session')).body.me.username).toBe('taken_name');
  });

  it('не больше 10 репостов в час, отмена репоста лимит не обходит', async () => {
    const author = await registerUser(app);
    const { client } = await registerUser(app);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const p = await author.client.post('/posts', { kind: 'note', text: `пост ${i}` });
      const r = await client.post('/posts', { kind: 'note', text: '', repostOfId: p.body.id });
      codes.push(r.status);
      if (r.status === 201) await client.del(`/posts/${r.body.id}`);
    }
    expect(codes).toEqual([...Array(10).fill(201), 429]);
  });
});

describe('Задача «я не робот»', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await createTestApp({ PROOF: 'on' });
  });
  afterAll(() => app.close());

  const solve = (challenge: string, bits: number) => {
    for (let n = 0; ; n++) if (leadingZeroBits(createHash('sha256').update(`${challenge}:${n}`).digest('hex')) >= bits) return `${challenge}:${n}`;
  };

  it('без решения, с чужим, старым или повторным решением вход не начинается', async () => {
    const { user } = await registerUser(app);
    const c = new Client(app);
    const start = (proof?: string, who = c) => who.request('POST', '/api/v1/auth/flow/start', { login: user.username }, proof ? { 'x-proof': proof } : {});
    expect((await start()).status).toBe(428);
    expect((await start('1.0.x.y:1')).status).toBe(428);
    const { challenge, bits } = (await c.get('/auth/proof?h=1')).body;
    expect(bits).toBe(14);
    expect((await start(solve(challenge, 0).replace(/:\d+$/, ':0'))).status).toBe(428);
    const good = solve(challenge, bits);
    expect((await start(good, new Client(app))).status).toBe(428); // другой адрес
    expect((await start(good)).status).toBe(200);
    expect((await start(good)).status).toBe(428); // второй раз
    const easier = challenge.replace(`.${bits}.`, '.1.');
    expect((await start(solve(easier, 1))).status).toBe(428);
    expect((await c.get('/auth/proof?h=0')).body.bits).toBe(16);
  });

  it('сбой базы — отказ, а не пропуск', async () => {
    const c = new Client(app);
    const { challenge, bits } = (await c.get('/auth/proof?h=1')).body;
    app.ctx.db.run('ALTER TABLE proof_spent RENAME TO proof_spent_x');
    const r = await c.request('POST', '/api/v1/auth/flow/start', { login: 'someone' }, { 'x-proof': solve(challenge, bits) });
    app.ctx.db.run('ALTER TABLE proof_spent_x RENAME TO proof_spent');
    expect(r.status).toBe(500);
  });
});
