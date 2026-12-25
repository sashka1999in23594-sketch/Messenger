import type { KeyServer, KeyStore, Registration } from '@omni/crypto';
import type { Client } from './helpers.js';

/** Ключи одного устройства в памяти. */
export class MemoryStore implements KeyStore {
  private readonly data = new Map<string, string>();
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

export class ApiKeyServer implements KeyServer {
  constructor(private readonly c: Client) {}
  register = async (r: Registration) => {
    const res = await this.c.put('/e2ee/device', r);
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    return res.body;
  };
  bundles = async (chatId: string, known: string[]) => (await this.c.post(`/e2ee/chats/${chatId}/bundles`, { known })).body;
}
