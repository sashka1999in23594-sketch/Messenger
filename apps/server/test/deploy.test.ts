import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SYSTEM_USER_ID } from '@omni/shared';
import { backup, resetData } from '../src/db/maintain.js';
import { seedDemo } from '../src/db/demo.js';
import { createTestApp } from './helpers.js';

describe('выкладка на свой сервер', () => {
  /** Собранный сайт из одной страницы и одного скрипта */
  const site = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'omni-web-'));
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'index.html'), '<div id="root"></div><script src="/assets/index-AbC.js"></script>');
    writeFileSync(path.join(dir, 'assets', 'index-AbC.js'), 'console.log(1)');
    return dir;
  };
  const prod = (origin: string) => createTestApp({ NODE_ENV: 'production', PUBLIC_ORIGIN: origin, WEB_DIST: site(), LOG_LEVEL: 'silent' });

  it('по http страница не требует https у скриптов, по https — требует', async () => {
    const http = await prod('http://sunnet.space');
    const plain = await http.inject('/');
    expect(plain.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    expect(plain.headers['strict-transport-security']).toBeUndefined();
    await http.close();
    const https = await prod('https://www.sunnet.space');
    const secure = await https.inject('/');
    expect(secure.headers['content-security-policy']).toContain('upgrade-insecure-requests');
    expect(secure.headers['strict-transport-security']).toContain('max-age=63072000');
    await https.close();
  });

  it('скрипты из /assets отдаются, неизвестный файл — 404, а не страница; в /health есть номер сборки', async () => {
    const app = await prod('https://www.sunnet.space');
    const js = await app.inject('/assets/index-AbC.js');
    expect([js.statusCode, js.body]).toEqual([200, 'console.log(1)']);
    expect((await app.inject('/assets/index-abc.js')).statusCode).toBe(404);
    expect((await app.inject('/api/v1/health')).json().build).toMatch(/^[0-9a-f]{12}$/);
    await app.close();
  });

  it('пароль TURN временный и подписан общим секретом', async () => {
    const app = await createTestApp({ TURN_SECRET: 'turn-secret', TURN_URLS: 'turn:sunnet.space:3478' });
    const { IceProvider } = await import('../src/modules/calls/ice.js');
    const { iceServers, relay } = await new IceProvider(app.ctx.config, app.log).get('u1');
    const turn = iceServers.at(-1)!;
    expect(relay).toBe(true);
    expect(turn.username).toMatch(/^\d+:u1$/);
    expect(Number(turn.username!.split(':')[0])).toBeGreaterThan(Date.now() / 1000);
    expect(turn.credential).toBe(createHmac('sha1', 'turn-secret').update(turn.username!).digest('base64'));
    expect(JSON.stringify(iceServers)).not.toContain('turn-secret');
    await app.close();
  });
});

describe('сброс базы', () => {
  it('остаются только владелец без телефона и Sunnet; копия делается заранее', async () => {
    const app = await createTestApp();
    const { db, config } = app.ctx;
    await seedDemo(db, config);
    db.run("UPDATE users SET phone = '+79990000000', bio = 'о себе' WHERE username = 'sasha'");
    const file = backup(db, config, 'before-reset');
    expect(readdirSync(path.dirname(file))).toHaveLength(1);
    const r = resetData(db, 'Sasha');
    expect(r.kept.sort()).toEqual(['sasha', 'sunnet']);
    for (const t of ['messages', 'chats', 'posts', 'stories', 'media', 'follows', 'notifications', 'comments']) expect(db.get<{ n: number }>(`SELECT count(*) AS n FROM ${t}`)!.n, t).toBe(0);
    expect(db.get('SELECT phone, bio FROM users WHERE username = :u', { u: 'sasha' })).toEqual({ phone: null, bio: '' });
    expect(db.get('SELECT 1 AS x FROM users WHERE id = :id', { id: SYSTEM_USER_ID })).toBeTruthy();
    expect(db.all('PRAGMA foreign_key_check')).toEqual([]);
    await app.close();
  });

  it('неизвестный владелец — ничего не удаляется', async () => {
    const app = await createTestApp();
    await seedDemo(app.ctx.db, app.ctx.config);
    expect(() => resetData(app.ctx.db, 'nobody')).toThrow('не найден');
    expect(app.ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM users')!.n).toBeGreaterThan(5);
    await app.close();
  });
});
