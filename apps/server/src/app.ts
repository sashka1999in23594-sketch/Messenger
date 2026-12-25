import { ensureOwner } from './modules/admin/commands.js';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { API_PREFIX, WS_HEARTBEAT_MS } from '@omni/shared';
import type { Config } from './config.js';
import { createServices, type Ctx } from './context.js';
import { Db } from './db/index.js';
import { migrate } from './db/migrate.js';
import { S3Storage } from './lib/s3.js';
import { registerWriteBudget } from './http/write-budget.js';
import { registerProof } from './http/proof.js';
import { registerSecurity } from './http/security.js';
import './http/types.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { flowRoutes } from './modules/auth/flow.routes.js';
import { passkeyRoutes } from './modules/auth/passkeys.routes.js';
import { chatsRoutes } from './modules/chats/chats.routes.js';
import { callsRoutes } from './modules/calls/calls.routes.js';
import { keysRoutes } from './modules/keys/keys.routes.js';
import { mediaRoutes } from './modules/media/media.routes.js';
import { miscRoutes } from './modules/misc.routes.js';
import { socialRoutes } from './modules/social/social.routes.js';
import { spacesRoutes } from './modules/spaces/spaces.routes.js';
import { statsRoutes } from './modules/stats/stats.routes.js';
import { liveRoutes } from './modules/live/live.routes.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { deskRoutes } from './modules/desk/desk.routes.js';
import { studioRoutes } from './modules/studio/studio.routes.js';
import { bridgeRoutes } from './modules/bridge/bridge.routes.js';
import { serversRoutes } from './modules/servers/servers.routes.js';
import { browserRoutes } from './modules/browser/browser.routes.js';
import { subscriptionsRoutes } from './modules/subscriptions/subscriptions.routes.js';
import { postsRoutes } from './modules/posts/posts.routes.js';
import { RealtimeHub } from './modules/realtime/hub.js';
import { wsRoutes } from './modules/realtime/ws.routes.js';
import { usersRoutes } from './modules/users/users.routes.js';

export async function buildApp(config: Config, opts: { db?: Db; storage?: S3Storage | null } = {}): Promise<FastifyInstance> {
  const db = opts.db ?? new Db(config.dbFile);
  const storage = opts.storage !== undefined ? opts.storage : config.storage ? new S3Storage(config.storage) : null;
  const app = Fastify({
    logger: config.isTest
      ? false
      : {
          level: config.logLevel,
          // Никогда не пишем в логи cookies, токены и пароли
          redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'],
        },
    // Доверяем ровно N прокси перед приложением (X-Forwarded-For дальше N хопов игнорируется)
    trustProxy: config.trustProxy > 0 ? (_addr: string, hop: number) => hop < config.trustProxy : false,
    bodyLimit: 256 * 1024,
    routerOptions: { maxParamLength: 128 },
  });

  migrate(db, (m) => app.log.info(m));
  const hub = new RealtimeHub();
  // Имена файлов сборки содержат хэши содержимого, поэтому хэш index.html — это номер версии сайта
  const indexFile = config.webDist ? path.join(config.webDist, 'index.html') : null;
  const build = indexFile && existsSync(indexFile) ? createHash('sha256').update(readFileSync(indexFile)).digest('hex').slice(0, 12) : 'dev';
  if (config.isProd && !config.https) {
    app.log.warn(`PUBLIC_ORIGIN=${config.publicOrigin} — без HTTPS не работают вход, звонки и уведомления. Выпустите сертификат (deploy/setup.sh) и укажите https://`);
  }
  const ctx: Ctx = { config, db, hub, storage, build, services: createServices(db, config, hub, storage) };
  ctx.services.mail.logger = ctx.services.media.logger = {
    info: (obj: unknown, msg?: string) => app.log.info(obj, msg),
    warn: (obj: unknown, msg?: string) => app.log.warn(obj, msg),
    error: (obj: unknown, msg?: string) => app.log.error(obj, msg),
  };
  app.decorate('ctx', ctx);

  await app.register(cookie, { hook: 'onRequest' });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    // Лимит по пользователю, если он вошёл, иначе — по IP
    keyGenerator: (req) => req.auth?.userId ?? req.ip,
    hook: 'preHandler',
  });
  await registerSecurity(app);
  if (config.isProd) registerWriteBudget(app);
  if (config.proof) registerProof(app);
  await app.register(multipart, {
    limits: { fileSize: Math.max(config.limits.videoBytes, config.limits.imageBytes, config.limits.fileBytes), files: 1, fields: 10, parts: 12 },
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(fastifyStatic, { root: config.uploadsDir, serve: false });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(flowRoutes);
      await api.register(passkeyRoutes);
      await api.register(usersRoutes);
      await api.register(keysRoutes);
      await api.register(chatsRoutes);
      await api.register(callsRoutes);
      await api.register(postsRoutes);
      await api.register(mediaRoutes);
      await api.register(miscRoutes);
      await api.register(socialRoutes);
      await api.register(spacesRoutes);
      await api.register(statsRoutes);
      await api.register(liveRoutes);
      await api.register(adminRoutes);
      await api.register(deskRoutes);
      await api.register(studioRoutes);
      await api.register(bridgeRoutes);
      await api.register(serversRoutes);
      await api.register(browserRoutes);
      await api.register(subscriptionsRoutes);
      await api.register(wsRoutes);
    },
    { prefix: API_PREFIX },
  );

  // В production сервер может сам отдавать собранный веб-клиент (один origin — проще и безопаснее)
  if (config.webDist && existsSync(config.webDist)) {
    // index.html отдаём сами: подставляем адрес сайта в превью для ссылок (og:image должен быть абсолютным)
    const indexHtml = readFileSync(path.join(config.webDist, 'index.html'), 'utf8').replaceAll('__ORIGIN__', config.publicOrigin);
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      index: false,
      decorateReply: false,
      wildcard: false,
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
      },
    });
    // SPA: все неизвестные не-API пути → index.html
    app.get('/*', (req, reply) => {
      if (req.url.startsWith('/api/')) return reply.callNotFound();
      // Старый файл сборки (после обновления сайта его уже нет) — честный 404, а не
      // index.html под видом скрипта: иначе страница остаётся пустой («чёрный экран»)
      if (/^\/(assets|icons|brand)\//.test(req.url) || /\.(js|css|map|png|svg|jpg|webp|woff2?)(\?|$)/.test(req.url)) {
        return reply.code(404).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send('Not found');
      }
      return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(indexHtml);
    });
  }

  // Первый человек на новом сервере получает консоль администратора сразу после регистрации
  app.addHook('onResponse', async (req, reply) => {
    if (reply.statusCode < 300 && req.method === 'POST' && /\/auth\/(register|signup\/complete|flow\/)/.test(req.url)) ensureOwner(app.ctx, config.adminUsernames);
  });

  hub.start(WS_HEARTBEAT_MS);
  app.addHook('onClose', async () => {
    hub.stop();
    if (!opts.db) db.close();
  });
  return app;
}
