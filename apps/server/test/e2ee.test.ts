import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiKeyServer, MemoryStore } from './e2ee.helpers.js';
import { E2eeEngine } from '@omni/crypto';
import type { SealedMessage } from '@omni/shared';
import { type Client, createTestApp, registerUser } from './helpers.js';

let app: FastifyInstance;
let alice: { c: Client; id: string; e: E2eeEngine };
let bob: { c: Client; id: string; e: E2eeEngine };
let chatId: string;

const device = async (c: Client, id: string) => {
  const e = new E2eeEngine(id, new MemoryStore(), new ApiKeyServer(c));
  await e.start();
  return e;
};
const make = async (name: string) => {
  const { client: c, user } = await registerUser(app, name);
  return { c, id: user.id, e: await device(c, user.id) };
};
let n = 0;
const cid = () => `test-e2ee-${String(n++).padStart(4, '0')}`;
const send = async (who: typeof alice, text: string, extra: Record<string, unknown> = {}) =>
  who.c.post(`/chats/${chatId}/messages`, { clientId: cid(), sealed: await who.e.seal(chatId, { v: 2, text }), ...extra });

describe('Сквозное шифрование на сервере', () => {
  beforeAll(async () => {
    app = await createTestApp({ E2EE: 'on' });
    alice = await make('alice_e2ee');
    bob = await make('bob_e2ee');
    chatId = (await alice.c.post('/chats/direct', { userId: bob.id })).body.id;
  });
  afterAll(() => app.close());

  it('открытый текст в личный чат не принимается, в базе его нет', async () => {
    expect((await alice.c.get(`/chats/${chatId}`)).body.e2ee).toBe(true);
    expect((await alice.c.post(`/chats/${chatId}/messages`, { clientId: cid(), text: 'открытый' })).status).toBe(400);
    const mixed = await send(alice, 'x', { text: 'и открытый рядом' });
    expect(mixed.status).toBe(400);
    const r = await send(alice, 'сверхсекретно');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: 'encrypted', text: null });
    const row = app.ctx.db.get<Record<string, unknown>>('SELECT * FROM messages WHERE id = :id', { id: r.body.id })!;
    expect(row.text).toBeNull();
    expect(JSON.stringify(row)).not.toContain('сверхсекретно');
  });

  it('собеседник получает только свои конверты и читает сообщение и его вид в списке чатов', async () => {
    await send(alice, 'привет, Боб');
    const list = (await bob.c.get(`/chats/${chatId}/messages`)).body.items as { id: string; sealed: SealedMessage }[];
    const m = list.at(-1)!;
    const bobDevice = (await bob.e.identity()).deviceId;
    expect(m.sealed.keys.map((k) => k.deviceId)).toEqual([bobDevice]);
    expect(await bob.e.open(m.sealed, m.id)).toEqual({ v: 2, text: 'привет, Боб' });
    const chat = (await bob.c.get('/chats')).body.items.find((c: { id: string }) => c.id === chatId);
    expect(chat.lastMessage.text).toBeNull();
    expect(await bob.e.open(chat.lastMessage.sealed, chat.lastMessage.id)).toEqual({ v: 2, text: 'привет, Боб' });
  });

  it('новое устройство: сервер требует зашифровать и для него', async () => {
    const second = await device(bob.c, bob.id);
    const stale = await send(alice, 'без второго устройства');
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('DEVICES_CHANGED');
    alice.e.forgetDevices(chatId);
    const r = await send(alice, 'теперь для обоих');
    expect(r.status).toBe(201);
    const m = (await bob.c.get(`/chats/${chatId}/messages`)).body.items.at(-1);
    expect(await second.open(m.sealed, m.id)).toEqual({ v: 2, text: 'теперь для обоих' });

    // Старое устройство передаёт новому ключи прежних сообщений
    const first = (await bob.c.get(`/chats/${chatId}/messages`)).body.items.find((x: { sealed: SealedMessage | null }) => x.sealed);
    await bob.e.open(first.sealed, first.id);
    const to = (await second.identity()).deviceId;
    const from = (await bob.e.identity()).deviceId;
    const bundle = (await bob.c.post(`/e2ee/devices/${to}/bundle`)).body;
    const items = await bob.e.shareWith(bundle, to, [{ messageId: first.id, iv: first.sealed.iv }]);
    expect((await bob.c.post('/e2ee/history', { deviceId: to, fromDeviceId: from, items })).body.shared).toBe(1);
    const again = (await bob.c.get(`/chats/${chatId}/messages`)).body.items.find((x: { id: string }) => x.id === first.id);
    expect(await second.open(again.sealed, first.id)).toMatchObject({ v: 2 });

    // Отозванное устройство больше ничего не получает
    expect((await bob.c.del(`/e2ee/devices/${to}`)).status).toBe(200);
    alice.e.forgetDevices(chatId);
    const last = await send(alice, 'после отзыва');
    expect(last.status).toBe(201);
    expect(app.ctx.db.get('SELECT 1 FROM message_keys WHERE message_id = :m AND device_id = :d', { m: last.body.id, d: to })).toBeUndefined();
  });

  it('чужим устройством не отправить, ключ известного устройства не подменить', async () => {
    const eve = await make('eve_e2ee');
    const s = await alice.e.seal(chatId, { v: 2, text: 'x' });
    expect((await bob.c.post(`/chats/${chatId}/messages`, { clientId: cid(), sealed: s })).status).toBe(403);
    expect((await eve.c.post(`/e2ee/chats/${chatId}/bundles`, { known: [] })).status).toBe(404);
    const id = await alice.e.identity();
    const spk = { keyId: 1, publicKey: id.pub, signature: 'AAAA' };
    const swap = await eve.c.put('/e2ee/device', { deviceId: id.deviceId, registrationId: 5, identityKey: (await eve.e.identity()).pub, signedPreKey: spk });
    expect(swap.status).toBe(400);
    const steal = await eve.c.put('/e2ee/device', { deviceId: id.deviceId, registrationId: 5, identityKey: id.pub, signedPreKey: spk });
    expect(steal.status).toBe(400);
  });

  it('правка шифруется заново, удаление стирает шифротекст и конверты, поиск на сервере пуст', async () => {
    alice.e.forgetDevices(chatId);
    const m = (await send(alice, 'черновик')).body;
    expect((await alice.c.patch(`/chats/${chatId}/messages/${m.id}`, { text: 'открытая правка' })).status).toBe(400);
    const e = await alice.c.patch(`/chats/${chatId}/messages/${m.id}`, { sealed: await alice.e.seal(chatId, { v: 2, text: 'чистовик' }) });
    expect(e.status).toBe(200);
    const seen = (await bob.c.get(`/chats/${chatId}/messages`)).body.items.at(-1);
    expect(await bob.e.open(seen.sealed, seen.id)).toEqual({ v: 2, text: 'чистовик' });
    expect((await bob.c.get(`/chats/${chatId}/search?q=чистовик`)).body.items).toEqual([]);
    await alice.c.del(`/chats/${chatId}/messages/${m.id}?forEveryone=true`);
    expect(app.ctx.db.get('SELECT ciphertext, iv FROM messages WHERE id = :id', { id: m.id })).toEqual({ ciphertext: null, iv: null });
    expect(app.ctx.db.all('SELECT * FROM message_keys WHERE message_id = :id', { id: m.id })).toEqual([]);
  });

  it('группа: новичок не видит прошлого, опрос уходит без текста, каналы остаются открытыми', async () => {
    const g = (await alice.c.post('/chats/group', { title: 'Группа', memberIds: [bob.id] })).body;
    const body = { v: 2, poll: { question: 'Где встречаемся?', options: ['Кафе', 'Парк'] } };
    const open = await alice.c.post(`/chats/${g.id}/messages`, { clientId: cid(), sealed: await alice.e.seal(g.id, body), poll: { question: 'Где встречаемся?', options: ['Кафе', 'Парк'] } });
    expect(open.status).toBe(400);
    const ok = await alice.c.post(`/chats/${g.id}/messages`, { clientId: cid(), sealed: await alice.e.seal(g.id, body), poll: { question: '·', options: ['1', '2'] } });
    expect(ok.status).toBe(201);
    expect(ok.body.poll.options.map((o: { text: string }) => o.text)).toEqual(['1', '2']);
    const carol = await make('carol_e2ee');
    expect((await alice.c.post(`/chats/${g.id}/members`, { userIds: [carol.id] })).status).toBeLessThan(300);
    const seen = (await carol.c.get(`/chats/${g.id}/messages`)).body.items;
    expect(seen.every((x: { kind: string }) => x.kind === 'system')).toBe(true);
    const ch = (await alice.c.post('/chats/channel', { title: 'Канал', handle: 'e2ee_channel_1' })).body;
    expect(ch.e2ee).toBe(false);
    expect((await alice.c.post(`/chats/${ch.id}/messages`, { clientId: cid(), text: 'всем' })).status).toBe(201);
  });

  it('отложенное сообщение хранится зашифрованным и доставляется', async () => {
    alice.e.forgetDevices(chatId);
    const sendAt = new Date(Date.now() + 120_000).toISOString();
    expect((await alice.c.post(`/chats/${chatId}/scheduled`, { text: 'потом', mediaIds: [], sendAt })).status).toBe(400);
    const s = await alice.c.post(`/chats/${chatId}/scheduled`, { mediaIds: [], sendAt, sealed: await alice.e.seal(chatId, { v: 2, text: 'потом' }) });
    expect(s.status).toBe(201);
    expect(await alice.e.open(s.body.sealed)).toEqual({ v: 2, text: 'потом' });
    const m = (await alice.c.post(`/chats/${chatId}/scheduled/${s.body.id}/send`)).body;
    const seen = (await bob.c.get(`/chats/${chatId}/messages`)).body.items.at(-1);
    expect(seen.id).toBe(m.id);
    expect(await bob.e.open(seen.sealed, seen.id)).toEqual({ v: 2, text: 'потом' });
  });

  it('выключить шифрование настройкой можно только в тестах', async () => {
    const { loadConfig } = await import('../src/config.js');
    expect(loadConfig({ NODE_ENV: 'development', E2EE: 'off' }).e2ee).toBe(true);
    expect(loadConfig({ NODE_ENV: 'production', E2EE: 'off', APP_SECRET: 'x'.repeat(40), PUBLIC_ORIGIN: 'https://example.org' }).e2ee).toBe(true);
  });
});
