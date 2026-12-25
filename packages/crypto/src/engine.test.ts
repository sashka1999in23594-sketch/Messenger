import { beforeEach, describe, expect, it } from 'vitest';
import type { E2eeBundle, E2eeDevice, SealedMessage, SealedPayload } from '@omni/shared';
import { E2eeEngine, LockError, openFile, safetyNumber, sealFile, verifyAction, type KeyStore, type Registration } from './index.js';

/** Хранилище в памяти: значения копируются, как в настоящей базе. */
class MemoryStore implements KeyStore {
  data = new Map<string, string>();
  private tail: Promise<unknown> = Promise.resolve();
  get = async <T>(k: string) => (this.data.has(k) ? (JSON.parse(this.data.get(k)!) as T) : undefined);
  put = async (k: string, v: unknown) => void this.data.set(k, JSON.stringify(v));
  del = async (k: string) => void this.data.delete(k);
  names = async (p: string) => [...this.data.keys()].filter((k) => k.startsWith(p));
  lock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  };
}

/** Сервер-почтальон: только публичные ключи. */
class FakeServer {
  devices = new Map<string, { d: E2eeDevice; reg: Registration; pre: Registration['preKeys'] }>();
  for(userId: string) {
    return {
      register: async (r: Registration) => {
        const row = this.devices.get(r.deviceId) ?? { d: { deviceId: r.deviceId, userId, identityKey: r.identityKey, registrationId: r.registrationId }, reg: r, pre: [] };
        row.reg = r;
        row.pre.push(...r.preKeys);
        this.devices.set(r.deviceId, row);
        return { preKeysLeft: row.pre.length };
      },
      bundles: async (_chat: string, known: string[]) => ({
        devices: [...this.devices.values()].map((x) => x.d),
        bundles: [...this.devices.values()].filter((x) => !known.includes(x.d.deviceId)).map((x) => this.bundle(x.d.deviceId)),
      }),
    };
  }
  bundle(deviceId: string): E2eeBundle {
    const x = this.devices.get(deviceId)!;
    return { ...x.d, signedPreKey: x.reg.signedPreKey, preKey: x.pre.shift() ?? null };
  }
}

let server: FakeServer;
const make = async (user: string) => {
  const store = new MemoryStore();
  const e = new E2eeEngine(user, store, server.for(user));
  await e.start();
  return { e, store, id: (await e.identity()).deviceId };
};
const asMessage = (s: SealedPayload, senderId: string, chatId = 'c1'): SealedMessage => ({ ...s, chatId, senderId, senderKey: server.devices.get(s.senderDeviceId)!.d.identityKey });
const reason = (p: Promise<unknown>) => p.then(() => 'opened', (e: unknown) => (e instanceof LockError ? e.reason : String(e)));

describe('Сквозное шифрование', () => {
  beforeEach(() => {
    server = new FakeServer();
  });

  it('читают все устройства участников, в том числе второе устройство отправителя', async () => {
    const a = await make('alice');
    const a2 = await make('alice');
    const b = await make('bob');
    for (let i = 0; i < 5; i++) {
      const s = await a.e.seal('c1', { text: `Привет ${i}` });
      expect(s.keys.map((k) => k.deviceId).sort()).toEqual([a2.id, b.id].sort());
      const m = asMessage(s, 'alice');
      expect(await a.e.open(m)).toEqual({ text: `Привет ${i}` });
      expect(await a2.e.open(m)).toEqual({ text: `Привет ${i}` });
      expect(await b.e.open(m)).toEqual({ text: `Привет ${i}` });
      const back = await b.e.seal('c1', { text: `Ответ ${i}` });
      expect(await a.e.open(asMessage(back, 'bob'))).toEqual({ text: `Ответ ${i}` });
    }
  });

  it('открытый текст не попадает в шифротекст, длина короткого сообщения скрыта', async () => {
    const a = await make('alice');
    await make('bob');
    const x = await a.e.seal('c1', { text: 'да' });
    const y = await a.e.seal('c1', { text: 'секретный пароль от сейфа' });
    expect(x.ciphertext.length).toBe(y.ciphertext.length);
    expect(JSON.stringify(y)).not.toContain('сейф');
    expect(atob(y.ciphertext)).not.toContain('text');
  });

  it('ключи сообщений одноразовые: повторно конверт не открыть, ключ каждый раз новый', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const s1 = asMessage(await a.e.seal('c1', { text: '1' }), 'alice');
    const s2 = asMessage(await a.e.seal('c1', { text: '1' }), 'alice');
    expect(s1.ciphertext).not.toBe(s2.ciphertext);
    await b.e.open(s1);
    await b.e.open(s2);
    // Forward secrecy: сессии остались, сохранённых ключей нет — старое сообщение уже не восстановить
    const stolen = new MemoryStore();
    for (const [k, v] of b.store.data) if (!k.startsWith('content:')) stolen.data.set(k, v);
    const thief = new E2eeEngine('bob', stolen, server.for('bob'));
    expect(await reason(thief.open(s1))).toBe('broken');
  });

  it('сообщения приходят не по порядку', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const list = [];
    for (let i = 0; i < 8; i++) list.push(asMessage(await a.e.seal('c1', { n: i }), 'alice'));
    const opened = await Promise.all([...list].reverse().map((m) => b.e.open<{ n: number }>(m)));
    expect(opened.map((x) => x.n)).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
  });

  it('подделка отклоняется: чужая подпись, чужое имя, другой чат, изменённый текст, повтор', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const eve = await make('eve');
    const s = await a.e.seal('c1', { text: 'переведи 100' });
    const m = asMessage(s, 'alice');
    expect(await reason(b.e.open({ ...m, chatId: 'c2' }))).toBe('bad-signature');
    expect(await reason(b.e.open({ ...m, senderId: 'eve' }))).toBe('bad-signature');
    expect(await reason(b.e.open({ ...m, ciphertext: m.ciphertext.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) }))).toBe('bad-signature');
    const forged = await eve.e.seal('c1', { text: 'переведи 100' });
    expect(await reason(b.e.open({ ...forged, chatId: 'c1', senderId: 'alice', senderKey: server.devices.get(eve.id)!.d.identityKey }))).toBe('bad-signature');
    expect(await reason(b.e.open({ ...forged, senderDeviceId: a.id, chatId: 'c1', senderId: 'alice', senderKey: m.senderKey }))).toBe('bad-signature');
    expect(await b.e.open(m, 'm1')).toEqual({ text: 'переведи 100' });
    expect(await b.e.open(m, 'm1')).toEqual({ text: 'переведи 100' });
    expect(await reason(b.e.open(m, 'm2'))).toBe('bad-signature');
  });

  it('сервер не может подсунуть чужой ключ под видом устройства собеседника', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const eve = await make('eve');
    server.devices.get(b.id)!.d.identityKey = server.devices.get(eve.id)!.d.identityKey;
    await expect(a.e.seal('c1', { text: 'x' })).rejects.toThrow('не соответствует владельцу');
  });

  it('новое устройство не читает старое, пока старое не передаст ключи', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const m = asMessage(await a.e.seal('c1', { text: 'раньше' }), 'alice');
    await b.e.open(m);
    const b2 = await make('bob');
    expect(await reason(b2.e.open(m))).toBe('no-key');
    const [shared] = await b.e.shareWith(server.bundle(b2.id), b2.id, [{ messageId: 'm1', iv: m.iv }]);
    expect(await b2.e.open({ ...m, keys: [{ deviceId: b2.id, type: shared!.type, body: shared!.body, from: b.id }] })).toEqual({ text: 'раньше' });
    // После появления нового устройства ключ рассылается и ему
    a.e.forgetDevices('c1');
    const next = await a.e.seal('c1', { text: 'дальше' });
    expect(await b2.e.open(asMessage(next, 'alice'))).toEqual({ text: 'дальше' });
  });

  it('пополняет одноразовые ключи и работает, когда они закончились', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const row = server.devices.get(b.id)!;
    expect(row.pre.length).toBeGreaterThanOrEqual(59);
    row.pre.length = 0;
    expect(await b.e.open(asMessage(await a.e.seal('c1', { text: 'без одноразового' }), 'alice'))).toEqual({ text: 'без одноразового' });
    await b.e.start();
    expect(row.pre.length).toBe(60);
  });

  it('файлы: обрезать, переставить куски или изменить байт незаметно нельзя', async () => {
    const data = new Uint8Array(2_300_000).map((_, i) => (i * 7) % 251);
    const { blob, key } = await sealFile(new Blob([data]));
    const back = new Uint8Array(await (await openFile(blob, key, 'image/png')).arrayBuffer());
    expect(back.length).toBe(data.length);
    expect(back[2_299_999]).toBe(data[2_299_999]);
    await expect(openFile(blob.slice(0, 4 + 1024 * 1024 + 16), key, 'image/png')).rejects.toThrow();
    const raw = new Uint8Array(await blob.arrayBuffer());
    raw[1_500_000]! ^= 1;
    await expect(openFile(new Blob([raw]), key, 'image/png')).rejects.toThrow();
  });

  it('подпись действия и код безопасности', async () => {
    const a = await make('alice');
    const b = await make('bob');
    const ka = server.devices.get(a.id)!.d.identityKey;
    const kb = server.devices.get(b.id)!.d.identityKey;
    const { signature } = await a.e.signAction('username|new_name|1');
    expect(await verifyAction('alice', ka, 'username|new_name|1', signature)).toBe(true);
    expect(await verifyAction('alice', ka, 'username|other|1', signature)).toBe(false);
    expect(await verifyAction('alice', kb, 'username|new_name|1', signature)).toBe(false);
    const list = [{ userId: 'alice', identityKey: ka }, { userId: 'bob', identityKey: kb }];
    expect(await safetyNumber(list)).toBe(await safetyNumber([...list].reverse()));
    expect(await safetyNumber(list)).toMatch(/^(\d{5} ){11}\d{5}$/);
  });
});
