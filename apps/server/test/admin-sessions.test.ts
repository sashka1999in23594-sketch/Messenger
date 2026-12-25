import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseCommand, parseDuration } from '../src/modules/admin/admin.routes.js';
import { Client, createTestApp, registerUser } from './helpers.js';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(async () => {
  await app.close();
});

describe('устройства и отзыв сеанса', () => {
  it('сеанс проверяется только по сохранённой строке', async () => {
    const { client, user } = await registerUser(app);
    expect((await client.get('/auth/session')).body.me.id).toBe(user.id);
    // Имитируем откат базы к копии без этого сеанса (диск Render временный)
    app.ctx.db.run('DELETE FROM sessions WHERE user_id = :id', { id: user.id });
    const again = await client.get('/auth/session');
    expect(again.body.me).toBeNull();
  });

  it('перенос токена в другой браузер без метки устройства не создаёт сеанс', async () => {
    const { client } = await registerUser(app);
    const anotherDevice = new Client(app);
    anotherDevice.cookies.set('omni_sid', client.cookies.get('omni_sid')!);
    expect((await anotherDevice.get('/auth/session')).body.me).toBeNull();
  });

  it('ротация сохраняет сеанс и отзывает старый токен', async () => {
    const { client, user } = await registerUser(app);
    const old = client.cookies.get('omni_sid')!;
    expect((await client.post('/auth/session/rotate')).status).toBe(200);
    expect(client.cookies.get('omni_sid')).not.toBe(old);
    expect((await client.get('/auth/session')).body.me.id).toBe(user.id);
    // Прежний токен доживает последнюю минуту (одновременные запросы), потом закрывает сеанс
    app.ctx.db.run('UPDATE sessions SET rotated_at = rotated_at - 61000 WHERE user_id = :u', { u: user.id });
    client.cookies.set('omni_sid', old);
    expect((await client.get('/auth/session')).body.me).toBeNull();
  });

});

describe('консоль администратора', () => {
  it('разбирает команды и сроки', () => {
    expect(parseCommand('/user.block("sashka", duration: 7d)')).toEqual({ name: 'user.block', pos: ['sashka'], named: { duration: '7d' } });
    expect(parseCommand('user.find(\'a, b\')')?.pos).toEqual(['a, b']);
    expect(parseCommand('rm -rf /')).toBeNull();
    expect(parseDuration('7d')).toBe(7 * 86_400_000);
    expect(parseDuration('15m')).toBe(15 * 60_000);
    expect(parseDuration('7 лет')).toBeNull();
  });

  it('обычный пользователь не может вызывать команды', async () => {
    const { client } = await registerUser(app);
    const res = await client.post('/admin/console', { command: '/help.all()' });
    expect(res.status).toBe(404) // консоль скрыта: для всех, кроме владельца, её как будто нет;
  });

  it('админ блокирует на срок, блокировка закрывает сеанс, всё пишется в журнал', async () => {
    const admin = await registerUser(app);
    const victim = await registerUser(app);
    app.ctx.db.run("UPDATE users SET role = 'admin', owner = 1 WHERE id = :id", { id: admin.user.id });
    const res = await admin.client.post('/admin/console', { command: `/user.block("${victim.user.username}", duration: 7d, reason: "спам")` });
    expect(res.body.ok).toBe(true);
    expect((await victim.client.get('/auth/session')).body.me).toBeNull();
    const un = await admin.client.post('/admin/console', { command: `/user.unblock("${victim.user.username}")` });
    expect(un.body.ok).toBe(true);
    const log = await admin.client.post('/admin/console', { command: '/audit.show()' });
    expect(log.body.lines.join('\n')).toContain('user.block');
    const badge = await admin.client.post('/admin/console', { command: `/badge.give("${victim.user.username}", "verified")` });
    expect(badge.body.ok).toBe(true);
  });

  it('консоль есть только у владельца: модератор и даже администратор её не видят', async () => {
    const mod = await registerUser(app);
    const admin = await registerUser(app);
    app.ctx.db.run("UPDATE users SET role = 'moderator' WHERE id = :id", { id: mod.user.id });
    app.ctx.db.run("UPDATE users SET role = 'admin' WHERE id = :id", { id: admin.user.id });
    expect((await mod.client.post('/admin/console', { command: `/role.grant("${mod.user.username}", "admin")` })).status).toBe(404);
    expect((await admin.client.post('/admin/console', { command: `/user.block("${mod.user.username}", duration: 1d)` })).status).toBe(404);
    expect((await admin.client.get('/admin/console/commands')).status).toBe(404);
  });
});
