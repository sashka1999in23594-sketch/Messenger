/**
 * Обслуживание базы на сервере:
 *   node dist/db/maintain.js backup               — согласованная копия рядом с базой (хранятся три последние)
 *   node dist/db/maintain.js reset --yes          — оставить только владельца и Sunnet, остальное стереть
 *
 * Сброс всегда сначала делает копию: вернуть всё назад можно, пока её не удалили.
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM_USER_ID } from '@omni/shared';
import { loadConfig, type Config } from '../config.js';
import { Db } from './index.js';
import { migrate } from './migrate.js';

const KEEP_BACKUPS = 3;
/** Способы входа владельца: без них после очистки он не попадёт в свой аккаунт */
const KEEP_FOR_OWNER = ['passkeys', 'recovery_codes', 'sessions'] as const;

export function backup(db: Db, config: Pick<Config, 'dataDir'>, label = 'auto'): string {
  const dir = path.join(config.dataDir, 'backups');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  db.run('VACUUM INTO :file', { file });
  const old = readdirSync(dir).filter((f) => f.startsWith(`${label}-`)).sort().slice(0, -KEEP_BACKUPS);
  for (const f of old) rmSync(path.join(dir, f), { force: true });
  return file;
}

/** Стирает всё, кроме аккаунтов владельца и Sunnet. Телефон и личные данные владельца тоже убираются. */
export function resetData(db: Db, owner: string): { kept: string[]; tables: number } {
  const me = db.get<{ id: string; username: string }>('SELECT id, username FROM users WHERE lower(username) = :u AND deleted_at IS NULL', { u: owner.toLowerCase() });
  if (!me) throw new Error(`Аккаунт @${owner} не найден — ничего не удалено`);
  const sys = { me: me.id, sys: SYSTEM_USER_ID };
  const tables = db
    .all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .filter((t) => t.name !== 'schema_migrations' && !/_fts(_|$)/.test(t.name));
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.tx(() => {
      for (const { name } of tables) {
        if (name === 'users') db.run('DELETE FROM users WHERE id NOT IN (:me, :sys)', sys);
        else if ((KEEP_FOR_OWNER as readonly string[]).includes(name)) db.run(`DELETE FROM ${name} WHERE user_id <> :me`, { me: me.id });
        else db.exec(`DELETE FROM ${name}`);
      }
      db.run(
        `UPDATE users SET phone = NULL, bio = '', website = NULL, location = NULL, avatar_media_id = NULL, banner_media_id = NULL,
           birth_date = NULL, gender = NULL, status_emoji = NULL, status_text = NULL, status_until = NULL, links = '[]',
           pinned_post_id = NULL, desk_prefs = NULL, updated_at = :now WHERE id = :me`,
        { me: me.id, now: Date.now() },
      );
      for (const fts of ['posts_fts', 'messages_fts']) db.exec(`INSERT INTO ${fts}(${fts}) VALUES ('rebuild')`);
      const broken = db.all('PRAGMA foreign_key_check');
      if (broken.length) throw new Error(`Остались ссылки на удалённые записи (${broken.length}) — сброс отменён`);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  db.exec('VACUUM');
  return { kept: db.all<{ username: string }>('SELECT username FROM users ORDER BY is_system').map((u) => u.username), tables: tables.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...flags] = process.argv.slice(2);
  const config = loadConfig();
  if (!existsSync(config.dbFile)) throw new Error(`База не найдена: ${config.dbFile}`);
  const db = new Db(config.dbFile);
  migrate(db);
  if (command === 'backup') {
    console.log(`Копия: ${backup(db, config)}`);
  } else if (command === 'reset') {
    const owner = config.adminUsernames[0] ?? 'sashka';
    if (!flags.includes('--yes')) {
      const n = (t: string) => db.get<{ n: number }>(`SELECT count(*) AS n FROM ${t}`)?.n ?? 0;
      console.log(`Будет удалено всё, кроме @${owner} и Sunnet: аккаунтов ${n('users') - 2}, сообщений ${n('messages')}, публикаций ${n('posts')}, файлов ${n('media')}.`);
      console.log('Чтобы выполнить, повторите команду с --yes');
    } else {
      const file = backup(db, config, 'before-reset');
      const r = resetData(db, owner);
      // Загруженные файлы больше ни к чему не относятся; копия базы их не содержит
      for (const f of readdirSync(config.uploadsDir)) rmSync(path.join(config.uploadsDir, f), { recursive: true, force: true });
      console.log(`Готово. Остались: ${r.kept.map((u) => `@${u}`).join(', ')}. Копия прежней базы: ${file}`);
    }
  } else {
    console.log('Команды: backup | reset [--yes]');
  }
  db.close();
}
