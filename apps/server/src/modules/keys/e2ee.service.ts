/**
 * Сквозное шифрование чатов по протоколу Signal (X3DH + Double Ratchet).
 * Сервер — слепой почтальон: хранит публичные ключи устройств и шифротекст,
 * а расшифровать не может — закрытые ключи не покидают устройства.
 *
 * Содержимое сообщения зашифровано один раз случайным ключом; сам ключ разослан
 * каждому устройству участников отдельным конвертом (message_keys). Устройство
 * получает только свои конверты.
 */
import { createHash } from 'node:crypto';
import type { E2eeBundle, E2eeDevice, E2eeEnvelope, SealedPayload } from '@omni/shared';
import { ErrorCode } from '@omni/shared';
import { Db } from '../../db/index.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import type { SecurityLog } from '../auth/security-log.js';
import type { RequestMeta } from '../../http/types.js';

interface DeviceRow {
  id: string;
  user_id: string;
  registration_id: number;
  identity_key: string;
  signed_prekey: string;
  label: string;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

/** Устройство, которое не появлялось дольше, новых сообщений не получает */
const DEVICE_IDLE_MS = 60 * 86_400_000;
const MAX_DEVICES = 12;
const MAX_PREKEYS = 200;

export interface RegisterDevice {
  deviceId: string;
  registrationId: number;
  identityKey: string;
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  preKeys: { keyId: number; publicKey: string }[];
}

export class E2eeService {
  constructor(
    private readonly db: Db,
    private readonly log: SecurityLog,
  ) {}

  /** Идентификатор устройства — отпечаток его ключа и владельца: подменить ключ или приписать устройство другому нельзя. */
  static deviceIdOf(userId: string, identityKey: string): string {
    return `d_${createHash('sha256').update(`sunnet-device-v1|${userId}|${identityKey}`).digest('base64url').slice(0, 32)}`;
  }

  /** Регистрирует устройство или обновляет его одноразовые ключи. Ключ личности устройства неизменен. */
  register(userId: string, input: RegisterDevice, meta: RequestMeta): { preKeysLeft: number } {
    if (input.deviceId !== E2eeService.deviceIdOf(userId, input.identityKey)) throw badRequest('Идентификатор не соответствует ключу устройства');
    const now = Date.now();
    this.db.tx(() => {
      const row = this.db.get<DeviceRow>('SELECT * FROM e2ee_devices WHERE id = :id', { id: input.deviceId });
      if (row && row.user_id !== userId) throw conflict('Идентификатор устройства уже занят');
      if (row && row.identity_key !== input.identityKey) throw conflict('Ключ устройства нельзя подменить');
      if (row?.revoked_at) throw conflict('Устройство отозвано — нужны новые ключи');
      const spk = JSON.stringify(input.signedPreKey);
      if (row) {
        this.db.run('UPDATE e2ee_devices SET signed_prekey = :spk, last_seen_at = :now, label = :label WHERE id = :id', { spk, now, label: meta.deviceName, id: row.id });
      } else {
        // Самые давние устройства уступают место новым
        const extra = this.db.all<{ id: string }>(
          'SELECT id FROM e2ee_devices WHERE user_id = :u AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT -1 OFFSET :max',
          { u: userId, max: MAX_DEVICES - 1 },
        );
        for (const d of extra) this.db.run('UPDATE e2ee_devices SET revoked_at = :now WHERE id = :id', { now, id: d.id });
        this.db.run(
          `INSERT INTO e2ee_devices (id, user_id, registration_id, identity_key, signed_prekey, label, created_at, last_seen_at)
           VALUES (:id, :u, :reg, :ik, :spk, :label, :now, :now)`,
          { id: input.deviceId, u: userId, reg: input.registrationId, ik: input.identityKey, spk, label: meta.deviceName, now },
        );
        this.log.record(userId, 'device_key_registered', meta, { deviceId: input.deviceId });
      }
      const room = MAX_PREKEYS - this.preKeysLeft(input.deviceId);
      for (const k of input.preKeys.slice(0, Math.max(0, room))) {
        this.db.run('INSERT OR IGNORE INTO e2ee_prekeys (device_id, key_id, public_key) VALUES (:d, :k, :p)', { d: input.deviceId, k: k.keyId, p: k.publicKey });
      }
    });
    return { preKeysLeft: this.preKeysLeft(input.deviceId) };
  }

  private preKeysLeft(deviceId: string): number {
    return this.db.get<{ n: number }>('SELECT count(*) AS n FROM e2ee_prekeys WHERE device_id = :d', { d: deviceId })?.n ?? 0;
  }

  /** Живые устройства участников чата. */
  chatDevices(chatId: string): E2eeDevice[] {
    return this.db
      .all<DeviceRow>(
        `SELECT d.* FROM e2ee_devices d JOIN chat_members m ON m.user_id = d.user_id
         WHERE m.chat_id = :c AND d.revoked_at IS NULL AND d.last_seen_at > :since ORDER BY d.id`,
        { c: chatId, since: Date.now() - DEVICE_IDLE_MS },
      )
      .map(toDevice);
  }

  /** Живые устройства одного человека. */
  devicesOf(userId: string): E2eeDevice[] {
    return this.db
      .all<DeviceRow>('SELECT * FROM e2ee_devices WHERE user_id = :u AND revoked_at IS NULL AND last_seen_at > :since', { u: userId, since: Date.now() - DEVICE_IDLE_MS })
      .map(toDevice);
  }

  ownDevices(userId: string): (E2eeDevice & { label: string; lastSeenAt: string })[] {
    return this.db
      .all<DeviceRow>('SELECT * FROM e2ee_devices WHERE user_id = :u AND revoked_at IS NULL ORDER BY last_seen_at DESC', { u: userId })
      .map((r) => ({ ...toDevice(r), label: r.label, lastSeenAt: new Date(r.last_seen_at).toISOString() }));
  }

  /** Ключи для первой отправки: каждому незнакомому устройству — один одноразовый ключ, он сразу стирается. */
  bundles(chatId: string, known: string[]): { devices: E2eeDevice[]; bundles: E2eeBundle[] } {
    const skip = new Set(known);
    return this.db.tx(() => {
      const devices = this.chatDevices(chatId);
      const bundles = devices.filter((d) => !skip.has(d.deviceId)).map((d) => this.bundle(d));
      return { devices, bundles };
    });
  }

  private bundle(d: E2eeDevice): E2eeBundle {
    const row = this.db.get<DeviceRow>('SELECT * FROM e2ee_devices WHERE id = :id', { id: d.deviceId })!;
    const pre = this.db.get<{ key_id: number; public_key: string }>(
      'DELETE FROM e2ee_prekeys WHERE device_id = :d AND key_id = (SELECT min(key_id) FROM e2ee_prekeys WHERE device_id = :d) RETURNING key_id, public_key',
      { d: d.deviceId },
    );
    return { ...d, signedPreKey: JSON.parse(row.signed_prekey) as E2eeBundle['signedPreKey'], preKey: pre ? { keyId: pre.key_id, publicKey: pre.public_key } : null };
  }

  /** Ключи другого своего устройства — для передачи истории. */
  ownBundle(userId: string, deviceId: string): E2eeBundle {
    const row = this.db.get<DeviceRow>('SELECT * FROM e2ee_devices WHERE id = :d AND user_id = :u AND revoked_at IS NULL', { d: deviceId, u: userId });
    if (!row) throw notFound('Устройство не найдено');
    return this.db.tx(() => this.bundle(toDevice(row)));
  }

  revoke(userId: string, deviceId: string): void {
    const r = this.db.run('UPDATE e2ee_devices SET revoked_at = :now WHERE id = :d AND user_id = :u AND revoked_at IS NULL', { now: Date.now(), d: deviceId, u: userId });
    if (!r.changes) throw notFound('Устройство не найдено');
    this.db.run('DELETE FROM e2ee_prekeys WHERE device_id = :d', { d: deviceId });
  }

  /** Конверты есть ровно для всех живых устройств чата — иначе кто-то из участников не прочитает сообщение. */
  assertSealed(userId: string, chatId: string, s: SealedPayload): void {
    const devices = this.chatDevices(chatId);
    const own = devices.find((d) => d.deviceId === s.senderDeviceId);
    if (!own || own.userId !== userId) throw forbidden('Устройство не принадлежит отправителю');
    const got = new Set(s.keys.map((k) => k.deviceId));
    if (got.size !== s.keys.length) throw badRequest('Повторяющиеся конверты');
    const need = devices.filter((d) => d.deviceId !== s.senderDeviceId).map((d) => d.deviceId);
    if (need.length !== got.size || need.some((id) => !got.has(id))) {
      throw new AppError(409, ErrorCode.DevicesChanged, 'Состав устройств изменился — сообщение нужно зашифровать заново');
    }
  }

  store(messageId: string, s: SealedPayload): void {
    this.db.run('DELETE FROM message_keys WHERE message_id = :m', { m: messageId });
    for (const k of s.keys) {
      this.db.run('INSERT INTO message_keys (message_id, device_id, type, body) VALUES (:m, :d, :t, :b)', { m: messageId, d: k.deviceId, t: k.type, b: k.body });
    }
  }

  /** Конверты зрителя (только для его устройств) по сообщениям. */
  keysFor(viewerId: string, messageIds: string[]): Map<string, E2eeEnvelope[]> {
    const out = new Map<string, E2eeEnvelope[]>();
    if (!messageIds.length) return out;
    const list = Db.inList(messageIds, 'mk');
    const rows = this.db.all<{ message_id: string; device_id: string; type: number; body: string; from_device: string | null }>(
      `SELECT k.* FROM message_keys k JOIN e2ee_devices d ON d.id = k.device_id
       WHERE d.user_id = :viewer AND k.message_id IN (${list.sql})`,
      { ...list.params, viewer: viewerId },
    );
    for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), { deviceId: r.device_id, type: r.type as 1 | 3, body: r.body, ...(r.from_device ? { from: r.from_device } : {}) }]);
    return out;
  }

  /** Публичные ключи устройств-отправителей (в том числе отозванных — старые сообщения ими подписаны). */
  identityKeys(deviceIds: (string | null)[]): Map<string, string> {
    const ids = [...new Set(deviceIds.filter((v): v is string => !!v))];
    if (!ids.length) return new Map();
    const list = Db.inList(ids, 'ik');
    return new Map(this.db.all<{ id: string; identity_key: string }>(`SELECT id, identity_key FROM e2ee_devices WHERE id IN (${list.sql})`, list.params).map((r) => [r.id, r.identity_key]));
  }

  /** Передача истории на новое своё устройство: ключи сообщений, зашифрованные для него старым устройством. */
  shareHistory(userId: string, fromDevice: string, toDevice: string, items: { messageId: string; type: 1 | 3; body: string }[]): number {
    const device = this.db.get<DeviceRow>('SELECT * FROM e2ee_devices WHERE id = :d AND user_id = :u AND revoked_at IS NULL', { d: toDevice, u: userId });
    const from = this.db.get('SELECT 1 FROM e2ee_devices WHERE id = :d AND user_id = :u AND revoked_at IS NULL', { d: fromDevice, u: userId });
    if (!device || !from) throw notFound('Устройство не найдено');
    let n = 0;
    this.db.tx(() => {
      for (const it of items) {
        // Только сообщения чатов, где человек состоит: чужому ничего не подложить
        const r = this.db.run(
          `INSERT OR IGNORE INTO message_keys (message_id, device_id, type, body, from_device)
           SELECT m.id, :d, :t, :b, :f FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = :u
           WHERE m.id = :m AND m.kind = 'encrypted' AND m.deleted_at IS NULL`,
          { d: toDevice, f: fromDevice, t: it.type, b: it.body, u: userId, m: it.messageId },
        );
        n += Number(r.changes);
      }
    });
    return n;
  }
}

const toDevice = (r: DeviceRow): E2eeDevice => ({ deviceId: r.id, userId: r.user_id, identityKey: r.identity_key, registrationId: r.registration_id });
