import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPrivateAddress } from '../src/modules/browser/browser.routes.js';
import { createTestApp, registerUser } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => app.close());

const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 1)]);

describe('выпуск Sunnet', () => {
  it('черновик истории доступен только автору и публикуется один раз', async () => {
    const author = await registerUser(app);
    const other = await registerUser(app);
    const first = (await author.client.upload(WEBM, 'first.webm')).body.id;
    const second = (await author.client.upload(WEBM, 'second.webm')).body.id;
    const body = { items: [{ mediaId: first, text: 'Первый' }, { mediaId: second, text: 'Второй' }] };
    const draft = await author.client.post('/me/story-drafts', body);
    expect(draft.status).toBe(201);
    const path = `/me/story-drafts/${draft.body.id}`;
    expect((await other.client.get('/me/story-drafts')).body.items).toHaveLength(0);
    expect((await other.client.del(path)).status).toBe(404);
    expect((await author.client.post(`${path}/publish`, { items: [...body.items, { mediaId: 'abcdefghijklm' }] })).status).toBeGreaterThanOrEqual(400);
    expect((await author.client.get('/me/story-drafts')).body.items).toHaveLength(1);
    expect((await author.client.post(`${path}/publish`, body)).body.items.map((item: { text: string }) => item.text)).toEqual(['Первый', 'Второй']);
    expect((await author.client.post(`${path}/publish`, body)).status).toBe(404);
  });

  it('репост видео видят подписчики, которые имеют доступ к оригиналу', async () => {
    const author = await registerUser(app);
    const reposter = await registerUser(app);
    const follower = await registerUser(app);
    await follower.client.post(`/users/${reposter.user.id}/follow`);
    const file = await author.client.upload(WEBM, 'film.webm', '?duration=60');
    const created = await author.client.post('/posts', { kind: 'short', text: 'Ролик', mediaIds: [file.body.id] });
    expect(created.status).toBe(201);
    expect((await reposter.client.post(`/posts/${created.body.id}/repost`, { followers: true })).status).toBe(200);
    const feed = await follower.client.get('/feed/following?kind=short');
    expect(feed.status).toBe(200);
    expect(feed.body.items).toContainEqual(expect.objectContaining({ id: created.body.id, repostedBy: expect.objectContaining({ id: reposter.user.id }) }));
    await reposter.client.patch('/me/privacy', { showReposts: 'nobody' });
    expect((await follower.client.get('/feed/following?kind=short')).body.items).not.toContainEqual(expect.objectContaining({ id: created.body.id }));
  });

  it('файл сохраняется из сообщения только участником и без дубликатов', async () => {
    const sender = await registerUser(app);
    const receiver = await registerUser(app);
    const other = await registerUser(app);
    const dialog = await sender.client.post('/chats/direct', { userId: receiver.user.id });
    const file = await sender.client.upload(WEBM, 'clip.webm');
    const message = await sender.client.post(`/chats/${dialog.body.id}/messages`, { clientId: 'send_file_release_test', mediaIds: [file.body.id] });
    expect(message.status).toBe(201);
    const input = { chatId: dialog.body.id, messageId: message.body.id, mediaId: file.body.id };
    expect((await other.client.post('/desk/items/from-message', input)).status).toBe(404);
    const saved = await receiver.client.post('/desk/items/from-message', input);
    expect(saved.status).toBe(201);
    expect((await receiver.client.post('/desk/items/from-message', input)).body.id).toBe(saved.body.id);
  });

  it('изолирует служебные диапазоны, сохраняя обычные публичные адреса', () => {
    for (const address of ['127.0.0.1', '100.64.0.1', '192.168.1.1', 'fd00::1', '::ffff:127.0.0.1', '2001:db8::1']) expect(isPrivateAddress(address)).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
  });
});
