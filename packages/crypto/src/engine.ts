/**
 * Сквозное шифрование сообщений по протоколу Signal.
 *
 *  • Содержимое шифруется случайным ключом AES-256-GCM, новым для каждого сообщения.
 *  • Этот ключ отдельно шифруется каждому устройству участников через сессию
 *    libsignal: X3DH при знакомстве, дальше Double Ratchet (ключи сменяются с каждым
 *    сообщением — утечка сегодняшнего не раскрывает вчерашние).
 *  • Шифротекст подписан ключом личности устройства-отправителя.
 *
 * Криптографию здесь не изобретаем: сессии и подписи — из библиотеки, AES — из Web Crypto.
 */
import {
  KeyHelper,
  SessionBuilder,
  SessionCipher,
  SignalProtocolAddress,
  type KeyPairType,
  type StorageType,
} from '@privacyresearch/libsignal-protocol-typescript';
import type { E2eeBundle, E2eeDevice, E2eeEnvelope, SealedMessage, SealedPayload } from '@omni/shared';
import { b64, decode, encode, randomBytes, unb64 } from './bytes.js';
import { deviceIdOf, sign, verify } from './signature.js';

/** Хранилище ключей устройства. В браузере — зашифрованная IndexedDB, в тестах — память. */
export interface KeyStore {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  /** Имена с этим началом */
  names(prefix: string): Promise<string[]>;
  /** Одно действие с ключами за раз — во всех вкладках сразу: иначе две вкладки испортят сессию */
  lock<T>(fn: () => Promise<T>): Promise<T>;
}

export interface Registration {
  deviceId: string;
  registrationId: number;
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  preKeys: { keyId: number; publicKey: string }[];
}

export interface KeyServer {
  register(input: Registration): Promise<{ preKeysLeft: number }>;
  bundles(chatId: string, known: string[]): Promise<{ devices: E2eeDevice[]; bundles: E2eeBundle[] }>;
}

export type LockReason = 'no-key' | 'bad-signature' | 'broken';
export class LockError extends Error {
  constructor(readonly reason: LockReason) {
    super(reason);
    this.name = 'LockError';
  }
}

interface StoredPair {
  pub: string;
  priv: string;
}
interface Identity extends StoredPair {
  deviceId: string;
  registrationId: number;
}
interface SignedKey extends StoredPair {
  sig: string;
  at: number;
}
interface ContentKey {
  k: string;
  /** Сообщение, которому принадлежит ключ: повтор того же шифротекста под другим номером — подделка */
  m?: string;
}

const PREKEYS = 60;
const PREKEYS_MIN = 20;
const SIGNED_TTL = 14 * 86_400_000;
const SIGNED_KEEP = 45 * 86_400_000;
const PAD = 256;

const pack = (p: KeyPairType): StoredPair => ({ pub: b64(p.pubKey), priv: b64(p.privKey) });
const unpack = (p: StoredPair): KeyPairType => ({ pubKey: unb64(p.pub).buffer, privKey: unb64(p.priv).buffer });
const context = (chatId: string, senderId: string, deviceId: string) => `sunnet-e2ee-v2|${chatId}|${senderId}|${deviceId}`;
const signedText = (ctx: string, iv: string, ciphertext: string) => `${ctx}|${iv}|${ciphertext}`;

export class E2eeEngine {
  private identityCache: Identity | null = null;
  private readonly contentKeys = new Map<string, ContentKey>();
  /** Имена устройств проверяются по отпечатку; владелец нужен, чтобы его посчитать */
  private readonly owners = new Map<string, string>();
  private readonly devicesOf = new Map<string, { at: number; devices: E2eeDevice[] }>();

  constructor(
    readonly userId: string,
    private readonly store: KeyStore,
    private readonly server: KeyServer,
  ) {}

  /** Забыть всё, что в памяти: ключи устройства созданы заново. */
  reset(): void {
    this.identityCache = null;
    this.devicesOf.clear();
  }

  // ─── Устройство ───

  async identity(): Promise<Identity> {
    if (this.identityCache) return this.identityCache;
    let id = await this.store.get<Identity>('identity');
    if (!id) {
      const pair = pack(await KeyHelper.generateIdentityKeyPair());
      id = { ...pair, registrationId: KeyHelper.generateRegistrationId(), deviceId: await deviceIdOf(this.userId, pair.pub) };
      await this.store.put('identity', id);
    }
    this.identityCache = id;
    return id;
  }

  /** Публикует ключи устройства и пополняет запас одноразовых. Вызывается при каждом входе в приложение. */
  async start(): Promise<string> {
    return this.store.lock(async () => {
      const id = await this.identity();
      const signed = await this.signedKey(id);
      const make = async (count: number) => {
        const from = ((await this.store.get<number>('next-prekey')) ?? 1) % 0xfffff0;
        const out: Registration['preKeys'] = [];
        for (let i = 0; i < count; i++) {
          const k = await KeyHelper.generatePreKey(from + i + 1);
          const pair = pack(k.keyPair);
          await this.store.put(`prekey:${k.keyId}`, pair);
          out.push({ keyId: k.keyId, publicKey: pair.pub });
        }
        await this.store.put('next-prekey', from + count);
        return out;
      };
      const base = { deviceId: id.deviceId, registrationId: id.registrationId, identityKey: id.pub, signedPreKey: signed };
      const { preKeysLeft } = await this.server.register({ ...base, preKeys: [] });
      if (preKeysLeft < PREKEYS_MIN) await this.server.register({ ...base, preKeys: await make(PREKEYS) });
      return id.deviceId;
    });
  }

  private async signedKey(id: Identity): Promise<Registration['signedPreKey']> {
    const current = (await this.store.get<number>('signed-current')) ?? 0;
    let key = current ? await this.store.get<SignedKey>(`signed:${current}`) : undefined;
    let keyId = current;
    if (!key || Date.now() - key.at > SIGNED_TTL) {
      keyId = current + 1;
      const made = await KeyHelper.generateSignedPreKey(unpack(id), keyId);
      key = { ...pack(made.keyPair), sig: b64(made.signature), at: Date.now() };
      await this.store.put(`signed:${keyId}`, key);
      await this.store.put('signed-current', keyId);
      // Старые нужны, пока собеседники могут прислать сообщение, начатое с них
      for (const name of await this.store.names('signed:')) {
        const old = await this.store.get<SignedKey>(name);
        if (old && Date.now() - old.at > SIGNED_KEEP) await this.store.del(name);
      }
    }
    return { keyId, publicKey: key.pub, signature: key.sig };
  }

  private readonly signal: StorageType = {
    getIdentityKeyPair: async () => unpack(await this.identity()),
    getLocalRegistrationId: async () => (await this.identity()).registrationId,
    isTrustedIdentity: async (name, key) => {
      const owner = this.owners.get(name);
      return !!owner && (await deviceIdOf(owner, b64(key))) === name;
    },
    // Имя устройства и есть отпечаток ключа — отдельная запись о доверии не нужна
    saveIdentity: async () => false,
    loadPreKey: async (id) => {
      const k = await this.store.get<StoredPair>(`prekey:${id}`);
      return k && unpack(k);
    },
    storePreKey: async (id, pair) => this.store.put(`prekey:${id}`, pack(pair)),
    removePreKey: async (id) => this.store.del(`prekey:${id}`),
    loadSignedPreKey: async (id) => {
      const k = await this.store.get<SignedKey>(`signed:${id}`);
      return k && unpack(k);
    },
    storeSignedPreKey: async () => undefined,
    removeSignedPreKey: async () => undefined,
    loadSession: async (address) => this.store.get<string>(`session:${address}`),
    storeSession: async (address, record) => this.store.put(`session:${address}`, record),
  };

  private address(deviceId: string): SignalProtocolAddress {
    return new SignalProtocolAddress(deviceId, 1);
  }

  // ─── Ключи сообщений ───

  private async contentKey(iv: string): Promise<ContentKey | undefined> {
    const hit = this.contentKeys.get(iv) ?? (await this.store.get<ContentKey>(`content:${iv}`));
    if (hit) this.contentKeys.set(iv, hit);
    return hit;
  }

  private async saveContentKey(iv: string, key: ContentKey): Promise<void> {
    this.contentKeys.set(iv, key);
    await this.store.put(`content:${iv}`, key);
  }

  private async envelope(deviceId: string, contentKey: Uint8Array<ArrayBuffer>): Promise<E2eeEnvelope> {
    const m = await new SessionCipher(this.signal, this.address(deviceId)).encrypt(contentKey.buffer);
    return { deviceId, type: m.type === 3 ? 3 : 1, body: btoa(m.body ?? '') };
  }

  private async meet(bundle: E2eeBundle): Promise<void> {
    if ((await deviceIdOf(bundle.userId, bundle.identityKey)) !== bundle.deviceId) throw new Error('Ключ устройства не соответствует владельцу');
    this.owners.set(bundle.deviceId, bundle.userId);
    // Подпись промежуточного ключа проверяет сама библиотека
    await new SessionBuilder(this.signal, this.address(bundle.deviceId)).processPreKey({
      identityKey: unb64(bundle.identityKey).buffer,
      registrationId: bundle.registrationId,
      signedPreKey: {
        keyId: bundle.signedPreKey.keyId,
        publicKey: unb64(bundle.signedPreKey.publicKey).buffer,
        signature: unb64(bundle.signedPreKey.signature).buffer,
      },
      ...(bundle.preKey ? { preKey: { keyId: bundle.preKey.keyId, publicKey: unb64(bundle.preKey.publicKey).buffer } } : {}),
    });
  }

  /** Устройства чата; с незнакомыми сразу устанавливаются сессии. */
  private async chatDevices(chatId: string, fresh: boolean): Promise<E2eeDevice[]> {
    const cached = this.devicesOf.get(chatId);
    if (!fresh && cached && Date.now() - cached.at < 5 * 60_000) return cached.devices;
    const known = (await this.store.names('session:')).map((n) => n.slice('session:'.length).replace(/\.1$/, ''));
    const { devices, bundles } = await this.server.bundles(chatId, known);
    for (const b of bundles) if (b.deviceId !== (await this.identity()).deviceId) await this.meet(b);
    for (const d of devices) {
      if ((await deviceIdOf(d.userId, d.identityKey)) !== d.deviceId) throw new Error('Ключ устройства не соответствует владельцу');
      this.owners.set(d.deviceId, d.userId);
    }
    this.devicesOf.set(chatId, { at: Date.now(), devices });
    return devices;
  }

  /** Забыть состав чата: вошёл новый участник или сервер ответил, что устройства изменились. */
  forgetDevices(chatId: string): void {
    this.devicesOf.delete(chatId);
  }

  async seal(chatId: string, body: unknown): Promise<SealedPayload> {
    return this.store.lock(async () => {
      const id = await this.identity();
      const devices = await this.chatDevices(chatId, false);
      const contentKey = randomBytes(32);
      const ivBytes = randomBytes(12);
      const iv = b64(ivBytes);
      const ctx = context(chatId, this.userId, id.deviceId);
      // Дополнение до кратной длины: по размеру шифротекста не угадать короткое сообщение
      const json = JSON.stringify(body);
      const plain = encode(json);
      const padded = encode(json + ' '.repeat((PAD - (plain.length % PAD)) % PAD));
      const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
      const ciphertext = b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: ivBytes, additionalData: encode(ctx) }, key, padded));
      const keys: E2eeEnvelope[] = [];
      for (const d of devices) if (d.deviceId !== id.deviceId) keys.push(await this.envelope(d.deviceId, contentKey));
      await this.saveContentKey(iv, { k: b64(contentKey) });
      return { v: 2, ciphertext, iv, senderDeviceId: id.deviceId, signature: await sign(unb64(id.priv).buffer, signedText(ctx, iv, ciphertext)), keys };
    });
  }

  /** Расшифровывает сообщение. messageId защищает от повторной подсунутой копии. */
  async open<T>(s: SealedMessage, messageId?: string): Promise<T> {
    const senderId = s.senderId ?? '';
    // Отпечаток связывает ключ с человеком: подписать чужим именем не получится
    if ((await deviceIdOf(senderId, s.senderKey)) !== s.senderDeviceId) throw new LockError('bad-signature');
    const ctx = context(s.chatId, senderId, s.senderDeviceId);
    if (!(await verify(s.senderKey, signedText(ctx, s.iv, s.ciphertext), s.signature))) throw new LockError('bad-signature');
    const known = (await this.contentKey(s.iv)) ?? (await this.unwrap(s, senderId));
    if (messageId) {
      if (known.m && known.m !== messageId) throw new LockError('bad-signature');
      if (!known.m) await this.saveContentKey(s.iv, { ...known, m: messageId });
    }
    try {
      const key = await crypto.subtle.importKey('raw', unb64(known.k), 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv), additionalData: encode(ctx) }, key, unb64(s.ciphertext));
      return JSON.parse(decode(plain)) as T;
    } catch {
      throw new LockError('broken');
    }
  }

  /** Достаёт ключ сообщения из конверта для этого устройства. */
  private unwrap(s: SealedMessage, senderId: string): Promise<ContentKey> {
    return this.store.lock(async () => {
      // Пока ждали очереди, другая вкладка могла уже открыть этот конверт
      const ready = await this.contentKey(s.iv);
      if (ready) return ready;
      const id = await this.identity();
      const env = s.keys.find((k) => k.deviceId === id.deviceId);
      if (!env) throw new LockError('no-key');
      const from = env.from ?? s.senderDeviceId;
      // Ключ могло передать другое моё устройство — тогда конверт от него, а не от автора
      this.owners.set(from, env.from ? this.userId : senderId);
      const cipher = new SessionCipher(this.signal, this.address(from));
      try {
        const body = atob(env.body);
        const raw = env.type === 3 ? await cipher.decryptPreKeyWhisperMessage(body, 'binary') : await cipher.decryptWhisperMessage(body, 'binary');
        if (raw.byteLength !== 32) throw new Error('bad key');
        const key = { k: b64(raw) };
        await this.saveContentKey(s.iv, key);
        return key;
      } catch {
        throw new LockError('broken');
      }
    });
  }

  /** Ключи прочитанных сообщений — новому своему устройству (только с явного согласия человека). */
  async shareWith(bundle: E2eeBundle | null, deviceId: string, items: { messageId: string; iv: string }[]): Promise<{ messageId: string; type: 1 | 3; body: string }[]> {
    return this.store.lock(async () => {
      this.owners.set(deviceId, this.userId);
      if (bundle) await this.meet(bundle);
      const out: { messageId: string; type: 1 | 3; body: string }[] = [];
      for (const it of items) {
        const known = await this.contentKey(it.iv);
        if (!known) continue;
        const e = await this.envelope(deviceId, unb64(known.k));
        out.push({ messageId: it.messageId, type: e.type, body: e.body });
      }
      return out;
    });
  }

  async hasSession(deviceId: string): Promise<boolean> {
    return (await this.store.get(`session:${this.address(deviceId).toString()}`)) !== undefined;
  }

  /** Подпись действия аккаунта (например, смены ника) ключом этого устройства. */
  async signAction(action: string): Promise<{ deviceId: string; signature: string }> {
    const id = await this.identity();
    return { deviceId: id.deviceId, signature: await sign(unb64(id.priv).buffer, `sunnet-action-v1|${this.userId}|${action}`) };
  }
}

export const verifyAction = (userId: string, identityKey: string, action: string, signature: string): Promise<boolean> =>
  verify(identityKey, `sunnet-action-v1|${userId}|${action}`, signature);
