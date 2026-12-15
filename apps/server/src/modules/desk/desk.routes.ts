/**
 * Рабочий стол = облако пользователя. Только свои записи: каждый запрос проверяет
 * владельца. Удаление — в корзину; окончательно стирается только из корзины и
 * только по одному элементу, чтобы ни один сбой или скрипт не снёс всё разом.
 * Файлы загружаются обычным /media (проверка сигнатуры: картинки, видео, аудио,
 * PDF, ZIP — исполняемые файлы не принимаются) и прикрепляются к значку здесь.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { newId } from '../../lib/ids.js';
import { badRequest, notFound, parse } from '../../lib/errors.js';
import { requireAuth } from '../../http/request.js';

interface Row {
  id: string;
  parent_id: string | null;
  kind: 'folder' | 'file' | 'project' | 'link';
  name: string;
  media_id: string | null;
  url: string | null;
  x: number | null;
  y: number | null;
  trashed_at: number | null;
  updated_at: number;
}

const name = z.string().trim().min(1).max(120);
/** Ярлык: сайт по https или раздел самого Sunnet («/servers»), но не «//чужой-хост». */
const httpsUrl = z
  .string()
  .max(500)
  .refine((u) => (u.startsWith('https://') && z.string().url().safeParse(u).success) || /^\/(?!\/)[\w\-/?=&.%]*$/.test(u), 'Только https-ссылки или разделы Sunnet');
const MAX_PROJECT_BYTES = 512 * 1024;
const prefsSchema = z.object({
  dock: z.array(z.string().max(40)).max(40).optional(),
  iconSize: z.enum(['s', 'm', 'l']).optional(),
  sort: z.enum(['manual', 'name', 'kind', 'date']).optional(),
});
const MAX_ITEMS = 5000;

export async function deskRoutes(app: FastifyInstance): Promise<void> {
  const { db, services } = app.ctx;
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  const toDto = (r: Row) => {
    const media = r.media_id ? services.media.items([r.media_id]).get(r.media_id) ?? null : null;
    return { id: r.id, parentId: r.parent_id, kind: r.kind, name: r.name, url: r.url, media, x: r.x, y: r.y, trashed: !!r.trashed_at, updatedAt: new Date(r.updated_at).toISOString() };
  };
  const own = (userId: string, id: string) => {
    const r = db.get<Row>('SELECT * FROM desk_items WHERE id = :id AND user_id = :u', { id, u: userId });
    if (!r) throw notFound();
    return r;
  };

  app.get('/desk/items', async (req) => {
    const { userId } = requireAuth(req);
    const q = parse(z.object({ trash: z.enum(['0', '1']).default('0') }), req.query);
    const rows = db.all<Row>(`SELECT * FROM desk_items WHERE user_id = :u AND trashed_at IS ${q.trash === '1' ? 'NOT NULL' : 'NULL'} ORDER BY created_at`, { u: userId });
    return { items: rows.map(toDto) };
  });

  app.post('/desk/items', limit, async (req, reply) => {
    const { userId } = requireAuth(req);
    const b = parse(
      z.object({
        kind: z.enum(['folder', 'file', 'project', 'link']),
        name,
        parentId: z.string().max(40).nullish(),
        mediaId: z.string().max(40).nullish(),
        url: httpsUrl.nullish(),
        x: z.number().int().min(0).max(200).nullish(),
        y: z.number().int().min(0).max(200).nullish(),
      }),
      req.body,
    );
    const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM desk_items WHERE user_id = :u', { u: userId })!.n;
    if (count >= MAX_ITEMS) throw badRequest('На столе слишком много элементов');
    if (b.parentId && own(userId, b.parentId).kind !== 'folder') throw notFound();
    // Файл можно прикрепить только свой
    if (b.mediaId && !db.get('SELECT 1 FROM media WHERE id = :id AND owner_id = :u', { id: b.mediaId, u: userId })) throw notFound();
    if (b.kind === 'file' && !b.mediaId) throw notFound();
    if (b.kind === 'link' && !b.url) throw notFound();
    const now = Date.now();
    const id = newId(now);
    db.run(
      `INSERT INTO desk_items (id, user_id, parent_id, kind, name, media_id, url, x, y, created_at, updated_at)
       VALUES (:id, :u, :p, :k, :n, :m, :url, :x, :y, :now, :now)`,
      { id, u: userId, p: b.parentId ?? null, k: b.kind, n: b.name, m: b.mediaId ?? null, url: b.kind === 'link' ? b.url : null, x: b.x ?? null, y: b.y ?? null, now },
    );
    return reply.status(201).send(toDto(own(userId, id)));
  });

  app.post('/desk/items/from-message', limit, async (req, reply) => {
    const { userId } = requireAuth(req);
    const id = z.string().min(8).max(64);
    const { chatId, messageId, mediaId } = parse(z.object({ chatId: id, messageId: id, mediaId: id }), req.body);
    const media = services.chats.attachmentForDesk(userId, chatId, messageId, mediaId);
    const item = db.tx(() => {
      const already = db.get<Row>(
        "SELECT * FROM desk_items WHERE user_id = :user AND media_id = :media AND kind = 'file' AND parent_id IS NULL AND trashed_at IS NULL LIMIT 1",
        { user: userId, media: media.id },
      );
      if (already) return already;
      const count = db.value<number>('SELECT COUNT(*) FROM desk_items WHERE user_id = :user', { user: userId }) ?? 0;
      if (count >= MAX_ITEMS) throw badRequest('На столе слишком много элементов');
      const now = Date.now();
      const itemId = newId(now);
      db.run(
        `INSERT INTO desk_items (id, user_id, kind, name, media_id, created_at, updated_at)
         VALUES (:id, :user, 'file', :name, :media, :now, :now)`,
        { id: itemId, user: userId, name: media.original_name?.slice(0, 120) || 'Файл из чата', media: media.id, now },
      );
      return own(userId, itemId);
    });
    return reply.status(201).send(toDto(item));
  });

  app.patch<{ Params: { id: string } }>('/desk/items/:id', limit, async (req) => {
    const { userId } = requireAuth(req);
    const item = own(userId, req.params.id);
    const b = parse(
      z.object({ name: name.optional(), x: z.number().int().min(0).max(200).optional(), y: z.number().int().min(0).max(200).optional(), parentId: z.string().max(40).nullable().optional() }),
      req.body,
    );
    if (b.parentId) {
      if (b.parentId === item.id || own(userId, b.parentId).kind !== 'folder') throw notFound();
      // Нельзя положить папку внутрь самой себя
      let cur: string | null = b.parentId;
      for (let i = 0; cur && i < 50; i++) {
        if (cur === item.id) throw notFound();
        cur = db.get<{ parent_id: string | null }>('SELECT parent_id FROM desk_items WHERE id = :id', { id: cur })?.parent_id ?? null;
      }
    }
    db.run(
      `UPDATE desk_items SET name = COALESCE(:n, name), x = COALESCE(:x, x), y = COALESCE(:y, y),
       parent_id = CASE WHEN :setParent = 1 THEN :p ELSE parent_id END, updated_at = :now WHERE id = :id`,
      { n: b.name ?? null, x: b.x ?? null, y: b.y ?? null, setParent: b.parentId !== undefined ? 1 : 0, p: b.parentId ?? null, now: Date.now(), id: item.id },
    );
    return toDto(own(userId, item.id));
  });

  /** В корзину (по умолчанию) или навсегда — только из корзины. */
  app.delete<{ Params: { id: string } }>('/desk/items/:id', limit, async (req) => {
    const { userId } = requireAuth(req);
    const item = own(userId, req.params.id);
    const forever = (req.query as { forever?: string }).forever === '1';
    if (forever) {
      if (!item.trashed_at) throw notFound();
      db.run('DELETE FROM desk_items WHERE id = :id', { id: item.id });
    } else db.run('UPDATE desk_items SET trashed_at = :now, updated_at = :now WHERE id = :id', { now: Date.now(), id: item.id });
    return { ok: true };
  });

  /**
   * Резервная копия облака: структура папок, ярлыки и проекты Студии с содержимым.
   * Файлы в копии — ссылки на ваши же загрузки; восстановятся, если ещё есть в хранилище.
   */
  app.get('/desk/backup', async (req) => {
    const { userId } = requireAuth(req);
    const rows = db.all<Row & { data: string | null }>('SELECT * FROM desk_items WHERE user_id = :u AND trashed_at IS NULL', { u: userId });
    return { version: 1, createdAt: new Date().toISOString(), items: rows.map((r) => ({ id: r.id, parentId: r.parent_id, kind: r.kind, name: r.name, mediaId: r.media_id, url: r.url, x: r.x, y: r.y, data: r.data ? (JSON.parse(r.data) as unknown) : null })) };
  });

  /** Восстановление из копии: создаёт недостающие элементы, ничего существующего не удаляет. */
  app.post('/desk/restore', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } }, bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const { userId } = requireAuth(req);
    const b = parse(
      z.object({
        items: z
          .array(
            z.object({
              id: z.string().max(40),
              parentId: z.string().max(40).nullable(),
              kind: z.enum(['folder', 'file', 'project', 'link']),
              name,
              mediaId: z.string().max(40).nullable(),
              url: httpsUrl.nullable(),
              x: z.number().int().min(0).max(200).nullable(),
              y: z.number().int().min(0).max(200).nullable(),
              data: z.record(z.string(), z.unknown()).nullable(),
            }),
          )
          .max(MAX_ITEMS),
      }),
      req.body,
    );
    const now = Date.now();
    const idMap = new Map<string, string>();
    let restored = 0;
    let skipped = 0;
    // Сначала папки (родители раньше детей), затем остальное
    const order = [...b.items].sort((a, c) => Number(c.kind === 'folder') - Number(a.kind === 'folder'));
    for (const it of order) {
      if (db.get('SELECT 1 FROM desk_items WHERE id = :id AND user_id = :u', { id: it.id, u: userId })) {
        idMap.set(it.id, it.id);
        continue;
      }
      if (it.kind === 'file' && (!it.mediaId || !db.get('SELECT 1 FROM media WHERE id = :id AND owner_id = :u AND deleted_at IS NULL', { id: it.mediaId, u: userId }))) {
        skipped++;
        continue;
      }
      const data = it.data ? JSON.stringify(it.data) : null;
      if (data && data.length > MAX_PROJECT_BYTES) {
        skipped++;
        continue;
      }
      const id = newId(now);
      idMap.set(it.id, id);
      db.run(
        `INSERT INTO desk_items (id, user_id, parent_id, kind, name, media_id, url, x, y, data, created_at, updated_at)
         VALUES (:id, :u, :p, :k, :n, :m, :url, :x, :y, :d, :now, :now)`,
        { id, u: userId, p: it.parentId ? (idMap.get(it.parentId) ?? null) : null, k: it.kind, n: it.name, m: it.kind === 'file' ? it.mediaId : null, url: it.kind === 'link' ? it.url : null, x: it.x, y: it.y, d: it.kind === 'project' ? data : null, now },
      );
      restored++;
    }
    return { restored, skipped };
  });

  /** Настройки стола (док, значки) — общие для всех устройств. */
  app.get('/desk/prefs', async (req) => {
    const { userId } = requireAuth(req);
    const raw = db.get<{ desk_prefs: string | null }>('SELECT desk_prefs FROM users WHERE id = :id', { id: userId })?.desk_prefs;
    try {
      return { prefs: raw ? prefsSchema.parse(JSON.parse(raw)) : {} };
    } catch {
      return { prefs: {} };
    }
  });
  app.put('/desk/prefs', limit, async (req) => {
    const { userId } = requireAuth(req);
    const prefs = parse(prefsSchema, req.body);
    db.run('UPDATE users SET desk_prefs = :p WHERE id = :id', { p: JSON.stringify(prefs), id: userId });
    return { prefs };
  });

  /** Содержимое проекта Студии (экраны, элементы, скрипты). */
  app.get<{ Params: { id: string } }>('/desk/items/:id/data', async (req) => {
    const { userId } = requireAuth(req);
    const item = own(userId, req.params.id);
    if (item.kind !== 'project') throw notFound();
    const raw = db.get<{ data: string | null }>('SELECT data FROM desk_items WHERE id = :id', { id: item.id })?.data;
    return { data: raw ? (JSON.parse(raw) as unknown) : null, updatedAt: new Date(item.updated_at).toISOString() };
  });
  app.put<{ Params: { id: string } }>('/desk/items/:id/data', { config: { rateLimit: { max: 240, timeWindow: '1 minute' } } }, async (req) => {
    const { userId } = requireAuth(req);
    const item = own(userId, req.params.id);
    if (item.kind !== 'project') throw notFound();
    const { data } = parse(z.object({ data: z.record(z.string(), z.unknown()) }), req.body);
    const json = JSON.stringify(data);
    if (json.length > MAX_PROJECT_BYTES) throw badRequest('Проект больше 512 КБ — вынесите картинки в ресурсы');
    const now = Date.now();
    db.run('UPDATE desk_items SET data = :d, updated_at = :now WHERE id = :id', { d: json, now, id: item.id });
    return { ok: true, updatedAt: new Date(now).toISOString() };
  });

  app.post<{ Params: { id: string } }>('/desk/items/:id/restore', limit, async (req) => {
    const { userId } = requireAuth(req);
    const item = own(userId, req.params.id);
    db.run('UPDATE desk_items SET trashed_at = NULL, updated_at = :now WHERE id = :id', { now: Date.now(), id: item.id });
    return toDto(own(userId, item.id));
  });
}
