import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

const RELEASE = 'sunnet-1.9';

export async function publishOverview(app: FastifyInstance): Promise<void> {
  const { db, config, services } = app.ctx;
  if (!config.webDist || db.get('SELECT 1 FROM release_overviews WHERE release = :release', { release: RELEASE })) return;
  const author = services.usersRepo.byUsername('sashka');
  if (!author?.owner || author.is_system || author.deleted_at) return;
  const folder = path.join(config.webDist, 'illustrations');
  const clip = path.join(folder, 'sunnet-overview.mp4');
  const cover = path.join(folder, 'sunnet-overview.webp');
  if (!existsSync(clip) || !existsSync(cover)) return;

  const poster = await services.media.store(author.id, createReadStream(cover), { originalName: 'sunnet-overview.webp' });
  const media = await services.media.store(author.id, createReadStream(clip), {
    originalName: 'sunnet-overview.mp4',
    posterId: poster.id,
    durationSec: 141,
    width: 540,
    height: 960,
  });
  db.tx(() => {
    if (db.get('SELECT 1 FROM release_overviews WHERE release = :release', { release: RELEASE })) return;
    const post = services.posts.create(author.id, {
      kind: 'short',
      title: 'Знакомство с Sunnet',
      text: 'Лента, истории, чаты, каналы, публикации и ключи доступа.',
      mediaIds: [media.id],
      visibility: 'public',
      commentsDisabled: false,
    });
    db.run('INSERT INTO release_overviews (release, post_id, created_at) VALUES (:release, :post, :now)', {
      release: RELEASE,
      post: post.id,
      now: Date.now(),
    });
  });
}
