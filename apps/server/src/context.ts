/**
 * Композиция приложения (composition root): здесь создаются все сервисы и
 * связываются зависимости. Модули не создают друг друга сами — поэтому их легко
 * тестировать по отдельности и заменять реализации (например, хранилище медиа на S3).
 */
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { S3Storage } from './lib/s3.js';
import { AccountExporter } from './modules/account/exporter.js';
import { AuthService } from './modules/auth/auth.service.js';
import { FlowStore } from './modules/auth/flow-store.js';
import { AuthFlowService } from './modules/auth/flow.service.js';
import { SignupService } from './modules/auth/signup.service.js';
import { Birthdays } from './modules/system/birthdays.js';
import { SystemService } from './modules/system/system.service.js';
import { EmailCodes } from './modules/auth/email-codes.js';
import { MailService } from './modules/mail/mail.service.js';
import { setMailOrigin } from './modules/mail/templates.js';
import { SecurityLog } from './modules/auth/security-log.js';
import { SessionService } from './modules/auth/sessions.js';
import { MessagesRepo } from './modules/chats/chats.repo.js';
import { PollsRepo } from './modules/chats/polls.repo.js';
import { CallsRepo } from './modules/calls/calls.repo.js';
import { CallsService } from './modules/calls/calls.service.js';
import { RoomsService } from './modules/calls/rooms.service.js';
import { FoldersService } from './modules/chats/folders.service.js';
import { InvitesService } from './modules/chats/invites.service.js';
import { ScheduledService } from './modules/chats/scheduled.service.js';
import { ChatsService } from './modules/chats/chats.service.js';
import { CommunitiesService } from './modules/communities/communities.service.js';
import { SpacesService } from './modules/spaces/spaces.service.js';
import { StatsService } from './modules/stats/stats.service.js';
import { LiveService } from './modules/live/live.service.js';
import { E2eeService } from './modules/keys/e2ee.service.js';
import { KeysService } from './modules/keys/keys.service.js';
import { MediaService } from './modules/media/media.service.js';
import { NotificationService } from './modules/notifications/notifications.service.js';
import { Policy } from './modules/policy/policy.service.js';
import { CommentsService } from './modules/posts/comments.service.js';
import { PostsService } from './modules/posts/posts.service.js';
import { RealtimeHub } from './modules/realtime/hub.js';
import { ReportsService } from './modules/reports/reports.service.js';
import { SearchService } from './modules/search/search.service.js';
import { StoriesService } from './modules/stories/stories.service.js';
import { UsersRepo } from './modules/users/users.repo.js';
import { UsersService } from './modules/users/users.service.js';
import { CollectionsService } from './modules/social/collections.service.js';
import { DraftsService } from './modules/social/drafts.service.js';
import { ListsService } from './modules/social/lists.service.js';
import { MutedWordsService } from './modules/social/muted-words.js';

export function createServices(db: Db, config: Config, hub: RealtimeHub, storage: S3Storage | null = null) {
  const media = new MediaService(db, config, storage);
  const usersRepo = new UsersRepo(db, media);
  const policy = new Policy(db);
  const sessions = new SessionService(db, config.sessionTtlMs);
  const securityLog = new SecurityLog(db);
  const notifications = new NotificationService(db, usersRepo, hub);
  const users = new UsersService(db, usersRepo, policy, media, notifications, hub);
  const keys = new KeysService(db, securityLog);
  const mail = new MailService(config);
  setMailOrigin(config.publicOrigin);
  const emailCodes = new EmailCodes(db, config.secret);
  const e2ee = new E2eeService(db, securityLog);
  const auth = new AuthService(db, config.secret, usersRepo, users, sessions, securityLog, notifications, hub, mail, emailCodes, config.publicOrigin, config.e2ee ? e2ee : null);
  sessions.onReuse = (userId, ip) => {
    securityLog.record(userId, 'session_reuse', { ip, userAgent: '', deviceName: '', deviceId: '' });
    notifications.notify({
      userId,
      type: 'security',
      entityType: 'session',
      link: '/settings/security/sessions',
      preview: 'Старый ключ сеанса использован повторно — сеанс закрыт. Если это были не вы, смените пароль.',
    });
  };
  const polls = new PollsRepo(db, usersRepo);
  const callsRepo = new CallsRepo(db, usersRepo);
  const messagesRepo = new MessagesRepo(db, usersRepo, media, polls, callsRepo, e2ee);
  const chats = new ChatsService(db, usersRepo, messagesRepo, policy, media, hub, notifications, keys, polls, e2ee, config.e2ee);
  // Служебный чат Sunnet, пошаговый вход и регистрация, дни рождения
  const system = new SystemService(db, chats);
  chats.setSystem(system);
  const flowStore = new FlowStore(db, config.secret);
  const authFlow = new AuthFlowService(db, flowStore, usersRepo, auth, sessions, system, mail, securityLog);
  const signup = new SignupService(db, flowStore, usersRepo, users, auth, system, mail, securityLog, config.publicOrigin);
  const birthdays = new Birthdays(db, system, notifications, mail, config.publicOrigin);
  const folders = new FoldersService(db);
  const invites = new InvitesService(db, chats, usersRepo, media, config.publicOrigin);
  const scheduled = new ScheduledService(db, chats, media, e2ee);
  const calls = new CallsService(db, callsRepo, chats, usersRepo, policy, hub);
  const rooms = new RoomsService(db, usersRepo, policy, hub, chats, e2ee);
  const posts = new PostsService(db, usersRepo, policy, media, notifications);
  const comments = new CommentsService(db, usersRepo, policy, posts, notifications);
  const drafts = new DraftsService(db, media, posts);
  const lists = new ListsService(db, usersRepo, posts);
  const collections = new CollectionsService(db, media, posts);
  const mutedWords = new MutedWordsService(db);
  const stories = new StoriesService(db, usersRepo, policy, media, notifications);
  const communities = new CommunitiesService(db, usersRepo, media, notifications);
  const spaces = new SpacesService(db, usersRepo, media, chats, policy, notifications, hub, config.publicOrigin);
  const stats = new StatsService(db, media);
  const live = new LiveService(db, usersRepo, policy, hub, notifications);
  const search = new SearchService(db, usersRepo, posts, chats, spaces, policy);
  const reports = new ReportsService(db);
  const exporter = new AccountExporter(db, users);

  // Присутствие: при уходе офлайн фиксируем время, подписчикам рассылаем событие
  hub.onPresence((userId, online) => {
    const now = Date.now();
    if (!online) db.run('UPDATE users SET last_seen_at = :now WHERE id = :id', { now, id: userId });
    for (const [watcherId, conns] of hub.presenceWatchersOf(userId)) {
      for (const c of conns) {
        hub.sendConn(c, { t: 'presence', userId, online, lastSeenAt: new Date(now).toISOString() });
      }
      void watcherId;
    }
  });

  return {
    mail,
    emailCodes,
    media,
    usersRepo,
    policy,
    sessions,
    securityLog,
    notifications,
    users,
    keys,
    e2ee,
    auth,
    system,
    flowStore,
    authFlow,
    signup,
    birthdays,
    chats,
    callsRepo,
    calls,
    rooms,
    folders,
    invites,
    scheduled,
    posts,
    comments,
    drafts,
    lists,
    collections,
    mutedWords,
    stories,
    communities,
    spaces,
    stats,
    live,
    search,
    reports,
    exporter,
  };
}

export type Services = ReturnType<typeof createServices>;

export interface Ctx {
  config: Config;
  db: Db;
  hub: RealtimeHub;
  /** Внешнее хранилище для копии базы и файлов (null — всё только на локальном диске) */
  storage: S3Storage | null;
  /** Номер веб-сборки: меняется с каждой выкладкой, по нему приложения узнают об обновлении */
  build: string;
  services: Services;
}
