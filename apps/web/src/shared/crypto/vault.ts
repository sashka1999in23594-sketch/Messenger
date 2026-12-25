/**
 * Хранилище ключей устройства: IndexedDB, каждое значение зашифровано AES-256-GCM.
 * Ключ хранилища создан неизвлекаемым — прочитать его байты не может даже эта страница.
 */
import { decode, encode, randomBytes, type KeyStore } from '@omni/crypto';

interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

export class Vault implements KeyStore {
  private db: Promise<IDBDatabase> | null = null;
  private key: Promise<CryptoKey> | null = null;

  constructor(private readonly name: string) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('values');
        req.result.createObjectStore('wrap');
      };
      req.onsuccess = () => {
        // Другая вкладка стирает хранилище — не мешаем
        req.result.onversionchange = () => {
          req.result.close();
          this.db = null;
        };
        resolve(req.result);
      };
      req.onerror = () => reject(req.error ?? new Error('Хранилище ключей недоступно'));
    });
    return this.db;
  }

  private async run<T>(store: 'values' | 'wrap', mode: IDBTransactionMode, act: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = act(tx.objectStore(store));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error('Хранилище ключей недоступно'));
      tx.onabort = () => reject(tx.error ?? new Error('Хранилище ключей недоступно'));
    });
  }

  private wrapKey(): Promise<CryptoKey> {
    this.key ??= (async () => {
      const saved = await this.run<CryptoKey | undefined>('wrap', 'readonly', (s) => s.get('key'));
      if (saved) return saved;
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      // add(), а не put(): если две вкладки создают ключ разом, победит одна
      await this.run('wrap', 'readwrite', (s) => s.add(fresh, 'key')).catch(() => undefined);
      return (await this.run<CryptoKey | undefined>('wrap', 'readonly', (s) => s.get('key')))!;
    })();
    return this.key;
  }

  async get<T>(name: string): Promise<T | undefined> {
    const row = await this.run<Sealed | undefined>('values', 'readonly', (s) => s.get(name));
    if (!row) return undefined;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv, additionalData: encode(name) }, await this.wrapKey(), row.data);
    return JSON.parse(decode(plain)) as T;
  }

  async put(name: string, value: unknown): Promise<void> {
    const iv = randomBytes(12);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(name) }, await this.wrapKey(), encode(JSON.stringify(value)));
    await this.run('values', 'readwrite', (s) => s.put({ iv, data } satisfies Sealed, name));
  }

  async del(name: string): Promise<void> {
    await this.run('values', 'readwrite', (s) => s.delete(name));
  }

  async names(prefix: string): Promise<string[]> {
    return (await this.run('values', 'readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)))).map(String);
  }

  private tail: Promise<unknown> = Promise.resolve();
  lock<T>(fn: () => Promise<T>): Promise<T> {
    if (navigator.locks) return navigator.locks.request(`vault:${this.name}`, fn) as Promise<T>;
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
