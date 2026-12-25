import { randomInt } from 'node:crypto';
import type {
  EmailPrefs,
  Me,
  ProfileLink,
  NotificationSettings,
  Paginated,
  PrivacySettings,
  UserProfile,
  UserSummary,
} from '@omni/shared';
import { SYSTEM_USER_ID, LIMITS } from '@omni/shared';
import type { Db } from '../../db/index.js';
import { bool, iso, isoOrNull } from '../../db/index.js';
import { badRequest, blocked, conflict, notFound } from '../../lib/errors.js';
import { verifyPassword } from '../../lib/crypto.js';
import type { MediaService } from '../media/media.service.js';
import type { NotificationService } from '../notifications/notifications.service.js';
import { Policy } from '../policy/policy.service.js';
import type { RealtimeHub } from '../realtime/hub.js';
import {
  DEFAULT_EMAIL_PREFS,
  DEFAULT_NOTIFICATIONS,
  DEFAULT_PRIVACY,
  emailPrefsOf,
  linksOf,
  notificationPrefsOf,
  privacyOf,
  statusOf,
  type UserRow,
  type UsersRepo,
} from './users.repo.js';
import { bumpStat } from '../stats/daily.js';

/** Курсор по смещению — для списков, где порядок не совпадает с id. */
export const offsetCursor = {
  decode: (c?: string) => (c && /^\d{1,7}$/.test(c) ? Number(c) : 0),
  next: (offset: number, got: number, limit: number) => (got > limit ? String(offset + limit) : null),
};

export class UsersService {
  constructor(
    private readonly db: Db,
    private readonly repo: UsersRepo,
    private readonly policy: Policy,
    private readonly media: MediaService,
    private readonly notifications: NotificationService,
    private readonly hub: RealtimeHub,
  ) {}

  /** Краткие профили по id, сохраняя порядок, — для списка привязанных аккаунтов. */
  summariesByIds(ids: string[]): UserSummary[] {
    const map = this.repo.summaries(ids);
    return ids.map((id) => map.get(id)).filter((v): v is UserSummary => !!v);
  }

  me(userId: string): Me {
    const u = this.repo.byId(userId);
    if (!u) throw notFound('Пользователь не найден');
    return {
      ...this.repo.toSummary(u),
      role: u.role,
      ...((u as { owner?: number }).owner ? { owner: true } : {}),
      bio: u.bio,
      website: u.website,
      location: u.location,
      bannerUrl: this.media.url(u.banner_media_id),
      createdAt: iso(u.created_at),
      twoFactorEnabled: bool(u.totp_enabled) || bool(u.email_2fa),
      twoFactor: { totp: bool(u.totp_enabled), email: bool(u.email_2fa) },
      email: u.email,
      emailVerified: !!u.email_verified_at,
      phone: u.phone,
      emailPrefs: emailPrefsOf(u),
      onboarded: !!u.onboarded_at,
      birthDate: u.birth_date,
      gender: u.gender ?? (u.birth_date ? 'unspecified' : null),
      passwordHint: u.password_hint,
      birthdayToday: isBirthdayToday(u.birth_date),
      privacy: privacyOf(u),
      notifications: notificationPrefsOf(u),
      counters: this.notifications.counters(userId),
      status: statusOf(u),
      links: linksOf(u),
      pinnedPostId: u.pinned_post_id,
    };
  }

  private requireUser(idOrUsername: string): UserRow {
    const u = /^[0-9A-HJKMNP-TV-Z]{26}$/.test(idOrUsername) ? this.repo.byId(idOrUsername) : this.repo.byUsername(idOrUsername);
    if (!u) throw notFound('Пользователь не найден');
    return u;
  }

  /** Просмотры профиля для статистики: один человек считается не чаще раза в полчаса. */
  private recentViews = new Map<string, number>();
  private countProfileView(viewerId: string, ownerId: string): void {
    if (viewerId === ownerId) return;
    const key = `${viewerId}:${ownerId}`;
    const now = Date.now();
    if ((this.recentViews.get(key) ?? 0) > now - 30 * 60_000) return;
    if (this.recentViews.size > 50_000) this.recentViews.clear();
    this.recentViews.set(key, now);
    bumpStat(this.db, 'profile_views', ownerId);
  }

  profile(viewerId: string, idOrUsername: string): UserProfile {
    const u = this.requireUser(idOrUsername);
    this.countProfileView(viewerId, u.id);
    const relationship = this.policy.relationship(viewerId, u.id);
    const stats = this.db.get<{ followers: number; following: number; posts: number }>(
      `SELECT
        (SELECT COUNT(*) FROM follows WHERE followee_id = :id AND status = 'accepted') AS followers,
        (SELECT COUNT(*) FROM follows WHERE follower_id = :id AND status = 'accepted') AS following,
        (SELECT COUNT(*) FROM posts WHERE author_id = :id AND deleted_at IS NULL AND repost_of_id IS NULL) AS posts`,
      { id: u.id },
    )!;
    const isBlockedBy = relationship?.blockedBy ?? false;
    return {
      ...this.repo.toSummary(u),
      bio: isBlockedBy ? '' : u.bio,
      website: isBlockedBy ? null : u.website,
      location: isBlockedBy ? null : u.location,
      bannerUrl: isBlockedBy ? null : this.media.url(u.banner_media_id),
      isPrivate: bool(u.is_private),
      createdAt: iso(u.created_at),
      stats,
      relationship,
      presence: this.presence(viewerId, u),
      canViewContent: this.policy.canViewContent(viewerId, u),
      canMessage: this.policy.canMessage(viewerId, u),
      status: isBlockedBy ? null : statusOf(u),
      links: isBlockedBy ? [] : linksOf(u),
      pinnedPostId: isBlockedBy ? null : u.pinned_post_id,
      phone: u.phone && (viewerId === u.id || (!isBlockedBy && this.policy.audienceAllows(privacyOf(u).showPhone, u.id, viewerId))) ? u.phone : null,
      mutualFollowers: viewerId === u.id || !this.policy.canViewContent(viewerId, u) || !this.policy.audienceAllows(privacyOf(u).showFollowers, u.id, viewerId)
        ? { count: 0, sample: [] } : this.mutualFollowers(viewerId, u.id),
      subscribed: !!this.db.get('SELECT 1 FROM post_subscriptions WHERE user_id = :v AND author_id = :u', { v: viewerId, u: u.id }),
      closeFriend: !!this.db.get('SELECT 1 FROM close_friends WHERE owner_id = :v AND friend_id = :u', { v: viewerId, u: u.id }),
      storyRing: this.storyRing(viewerId, u),
    };
  }

  /** Ваши подписки, которые подписаны и на этого человека («Подписаны: Алиса и ещё 3») */
  private mutualFollowers(viewerId: string, targetId: string): UserProfile['mutualFollowers'] {
    const rows = this.db.all<{ id: string }>(
      `SELECT f1.followee_id AS id FROM follows f1
       JOIN follows f2 ON f2.follower_id = f1.followee_id AND f2.followee_id = :t AND f2.status = 'accepted'
       JOIN users x ON x.id = f1.followee_id AND x.deleted_at IS NULL
       WHERE f1.follower_id = :v AND f1.status = 'accepted' AND f1.followee_id != :t
       ORDER BY f2.created_at DESC LIMIT 200`,
      { v: viewerId, t: targetId },
    );
    const sample = this.repo.summaries(rows.slice(0, 3).map((r) => r.id));
    return { count: rows.length, sample: rows.slice(0, 3).map((r) => sample.get(r.id)).filter((x): x is UserSummary => !!x) };
  }

  private storyRing(viewerId: string, u: UserRow): UserProfile['storyRing'] {
    if (!this.policy.canViewContent(viewerId, u)) return null;
    const r = this.db.get<{ n: number; unseen: number | null }>(
      `SELECT COUNT(*) AS n, SUM(NOT EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.user_id = :v)) AS unseen
       FROM stories s WHERE s.author_id = :u AND s.deleted_at IS NULL AND s.expires_at > :now AND ${Policy.visibleStoriesSql()}`,
      { u: u.id, v: viewerId, now: Date.now() },
    );
    if (!r?.n) return null;
    return viewerId !== u.id && (r.unseen ?? 0) > 0 ? 'unseen' : 'seen';
  }

  // ─── Статус, ссылки, закреп, «колокольчик» ────────────────────────────────

  setStatus(userId: string, input: { emoji: string; text: string; durationHours: number } | null): Me {
    this.db.run('UPDATE users SET status_emoji = :e, status_text = :t, status_until = :until, updated_at = :now WHERE id = :id', {
      e: input?.emoji ?? null,
      t: input?.text || null,
      until: input?.durationHours ? Date.now() + input.durationHours * 3600_000 : null,
      now: Date.now(),
      id: userId,
    });
    return this.me(userId);
  }

  /** Сменить номер: нужен пароль — номер используется для входа */
  async changePhone(userId: string, phone: string, password: string): Promise<Me> {
    const u = this.requireUser(userId);
    if (!(await verifyPassword(password, u.password_hash)).ok) throw badRequest('Неверный пароль', { password: 'Неверный пароль' });
    const taken = this.repo.byPhone(phone);
    if (taken && taken.id !== userId) throw conflict('Этот номер уже привязан к другому аккаунту', { phone: 'Номер уже используется' });
    this.db.run('UPDATE users SET phone = :p, updated_at = :now WHERE id = :id', { p: phone, now: Date.now(), id: userId });
    return this.me(userId);
  }

  setLinks(userId: string, links: ProfileLink[]): Me {
    const clean = links.map((l) => ({ title: l.title || new URL(l.url).hostname.replace(/^www\./, ''), url: l.url }));
    this.db.run('UPDATE users SET links = :l, updated_at = :now WHERE id = :id', { l: JSON.stringify(clean), now: Date.now(), id: userId });
    return this.me(userId);
  }

  pinPost(userId: string, postId: string | null): Me {
    if (postId) {
      const p = this.db.get('SELECT 1 FROM posts WHERE id = :p AND author_id = :u AND deleted_at IS NULL AND community_id IS NULL', { p: postId, u: userId });
      if (!p) throw notFound('Публикация не найдена');
    }
    this.db.run('UPDATE users SET pinned_post_id = :p, updated_at = :now WHERE id = :id', { p: postId, now: Date.now(), id: userId });
    return this.me(userId);
  }

  /** «Колокольчик»: уведомлять о новых публикациях автора */
  subscribe(viewerId: string, targetId: string, on: boolean): void {
    if (viewerId === targetId) throw badRequest('Нельзя подписаться на уведомления о себе');
    const target = this.repo.byId(targetId);
    if (!target) throw notFound('Пользователь не найден');
    if (on) {
      if (!this.policy.canViewContent(viewerId, target)) throw badRequest('Сначала подпишитесь на автора');
      this.db.run('INSERT OR IGNORE INTO post_subscriptions (user_id, author_id, created_at) VALUES (:v, :a, :now)', { v: viewerId, a: targetId, now: Date.now() });
    } else {
      this.db.run('DELETE FROM post_subscriptions WHERE user_id = :v AND author_id = :a', { v: viewerId, a: targetId });
    }
  }

  presence(viewerId: string, u: UserRow): UserProfile['presence'] {
    if (!this.policy.canSeePresence(viewerId, u)) return null;
    return { online: this.hub.isOnline(u.id), lastSeenAt: isoOrNull(u.last_seen_at) };
  }

  updateProfile(
    userId: string,
    input: Partial<{
      displayName: string;
      birthDate: string;
      gender: 'male' | 'female' | 'unspecified';
      bio: string;
      website: string;
      location: string;
      avatarMediaId: string | null;
      bannerMediaId: string | null;
    }>,
  ): Me {
    if (input.avatarMediaId) this.media.assertOwned(userId, [input.avatarMediaId], ['image']);
    if (input.bannerMediaId) this.media.assertOwned(userId, [input.bannerMediaId], ['image']);
    const sets: string[] = [];
    const params: Record<string, unknown> = { id: userId, now: Date.now() };
    const map: Record<string, string> = {
      displayName: 'display_name',
      birthDate: 'birth_date',
      gender: 'gender',
      bio: 'bio',
      website: 'website',
      location: 'location',
      avatarMediaId: 'avatar_media_id',
      bannerMediaId: 'banner_media_id',
    };
    for (const [key, col] of Object.entries(map)) {
      const v = (input as Record<string, unknown>)[key];
      if (v === undefined) continue;
      sets.push(`${col} = :${key}`);
      params[key] = (v === '' && (key === 'website' || key === 'location')) || (key === 'gender' && v === 'unspecified') ? null : v;
    }
    if (sets.length) this.db.run(`UPDATE users SET ${sets.join(', ')}, updated_at = :now WHERE id = :id`, params);
    return this.me(userId);
  }

  updatePrivacy(userId: string, input: Partial<PrivacySettings>): PrivacySettings {
    const u = this.requireUser(userId);
    const current = privacyOf(u);
    const next = { ...current, ...input };
    const { isPrivate, showInSearch, ...rest } = next;
    const stored = Object.fromEntries(Object.keys(DEFAULT_PRIVACY).map((k) => [k, (rest as Record<string, unknown>)[k]]));
    this.db.tx(() => {
      this.db.run('UPDATE users SET is_private = :p, searchable = :s, privacy = :json, updated_at = :now WHERE id = :id', {
        p: isPrivate,
        s: showInSearch,
        json: JSON.stringify(stored),
        now: Date.now(),
        id: userId,
      });
      // Профиль стал открытым — принимаем все ожидающие заявки
      if (current.isPrivate && !isPrivate) {
        this.db.run("UPDATE follows SET status = 'accepted' WHERE followee_id = :id AND status = 'pending'", { id: userId });
      }
    });
    return next;
  }

  updateNotificationPrefs(userId: string, input: Partial<NotificationSettings>): NotificationSettings {
    const u = this.requireUser(userId);
    const next = { ...notificationPrefsOf(u), ...input };
    const stored = Object.fromEntries(Object.keys(DEFAULT_NOTIFICATIONS).map((k) => [k, (next as Record<string, unknown>)[k]]));
    this.db.run('UPDATE users SET notification_prefs = :json, updated_at = :now WHERE id = :id', {
      json: JSON.stringify(stored),
      now: Date.now(),
      id: userId,
    });
    return next;
  }

  updateEmailPrefs(userId: string, input: Partial<EmailPrefs>): EmailPrefs {
    const u = this.requireUser(userId);
    const next = { ...emailPrefsOf(u), ...input };
    const stored = Object.fromEntries(Object.keys(DEFAULT_EMAIL_PREFS).map((k) => [k, (next as Record<string, unknown>)[k]]));
    this.db.run('UPDATE users SET email_prefs = :json, updated_at = :now WHERE id = :id', { json: JSON.stringify(stored), now: Date.now(), id: userId });
    return next;
  }

  /** Знакомство с приложением после регистрации пройдено (или пропущено). */
  markOnboarded(userId: string): void {
    this.db.run('UPDATE users SET onboarded_at = coalesce(onboarded_at, :now) WHERE id = :id', { now: Date.now(), id: userId });
  }

  // ─── Подписки ─────────────────────────────────────────────────────────────

  follow(viewerId: string, targetId: string): { status: 'accepted' | 'pending' } {
    if (viewerId === targetId) throw badRequest('Нельзя подписаться на себя');
    const target = this.requireUser(targetId);
    if (this.policy.blockedEitherWay(viewerId, target.id)) throw blocked();
    const existing = this.db.get<{ status: 'accepted' | 'pending' }>(
      'SELECT status FROM follows WHERE follower_id = :a AND followee_id = :b',
      { a: viewerId, b: target.id },
    );
    if (existing) return { status: existing.status };
    const status = bool(target.is_private) ? 'pending' : 'accepted';
    this.db.run('INSERT INTO follows (follower_id, followee_id, status, created_at) VALUES (:a, :b, :s, :now)', {
      a: viewerId,
      b: target.id,
      s: status,
      now: Date.now(),
    });
    if (status === 'accepted') bumpStat(this.db, 'followers_gained', target.id);
    const me = this.repo.byId(viewerId)!;
    this.notifications.notify({
      userId: target.id,
      type: status === 'pending' ? 'follow_request' : 'follow',
      actorId: viewerId,
      entityType: 'user',
      entityId: viewerId,
      link: status === 'pending' ? '/notifications/requests' : `/u/${me.username}`,
    });
    return { status };
  }

  unfollow(viewerId: string, targetId: string): void {
    const r = this.db.run("DELETE FROM follows WHERE follower_id = :a AND followee_id = :b AND status = 'accepted'", { a: viewerId, b: targetId });
    if (r.changes) bumpStat(this.db, 'followers_lost', targetId);
    this.db.run('DELETE FROM follows WHERE follower_id = :a AND followee_id = :b', { a: viewerId, b: targetId });
    this.db.run('DELETE FROM post_subscriptions WHERE user_id = :a AND author_id = :b', { a: viewerId, b: targetId });
  }

  removeFollower(userId: string, followerId: string): void {
    const r = this.db.run("DELETE FROM follows WHERE follower_id = :a AND followee_id = :b AND status = 'accepted'", { a: followerId, b: userId });
    if (r.changes) bumpStat(this.db, 'followers_lost', userId);
    this.db.run('DELETE FROM follows WHERE follower_id = :a AND followee_id = :b', { a: followerId, b: userId });
    this.db.run('DELETE FROM post_subscriptions WHERE user_id = :a AND author_id = :b', { a: followerId, b: userId });
  }

  followRequests(userId: string): UserSummary[] {
    const ids = this.db
      .all<{ follower_id: string }>(
        "SELECT follower_id FROM follows WHERE followee_id = :u AND status = 'pending' ORDER BY created_at DESC LIMIT 200",
        { u: userId },
      )
      .map((r) => r.follower_id);
    const map = this.repo.summaries(ids);
    return ids.map((id) => map.get(id)).filter((v): v is UserSummary => !!v);
  }

  answerFollowRequest(userId: string, followerId: string, accept: boolean): void {
    if (accept) {
      const r = this.db.run(
        "UPDATE follows SET status = 'accepted' WHERE follower_id = :f AND followee_id = :u AND status = 'pending'",
        { f: followerId, u: userId },
      );
      if (r.changes) {
        bumpStat(this.db, 'followers_gained', userId);
        const me = this.repo.byId(userId)!;
        this.notifications.notify({
          userId: followerId,
          type: 'follow_accepted',
          actorId: userId,
          entityType: 'user',
          entityId: userId,
          link: `/u/${me.username}`,
        });
      }
    } else {
      this.db.run("DELETE FROM follows WHERE follower_id = :f AND followee_id = :u AND status = 'pending'", { f: followerId, u: userId });
    }
    this.notifications.pushCounters(userId);
  }

  followList(viewerId: string, targetId: string, which: 'followers' | 'following', cursor?: string, limit = 50): Paginated<UserSummary> {
    const target = this.requireUser(targetId);
    if (!this.policy.canViewContent(viewerId, target) || !this.policy.audienceAllows(privacyOf(target).showFollowers, target.id, viewerId)) return { items: [], nextCursor: null };
    const offset = offsetCursor.decode(cursor);
    const sql =
      which === 'followers'
        ? "SELECT follower_id AS id FROM follows WHERE followee_id = :t AND status = 'accepted' ORDER BY created_at DESC LIMIT :l OFFSET :o"
        : "SELECT followee_id AS id FROM follows WHERE follower_id = :t AND status = 'accepted' ORDER BY created_at DESC LIMIT :l OFFSET :o";
    const ids = this.db.all<{ id: string }>(sql, { t: target.id, l: limit + 1, o: offset }).map((r) => r.id);
    const map = this.repo.summaries(ids.slice(0, limit));
    return {
      items: ids.slice(0, limit).map((id) => map.get(id)).filter((v): v is UserSummary => !!v),
      nextCursor: offsetCursor.next(offset, ids.length, limit),
    };
  }

  suggestions(viewerId: string, limit = 10): UserSummary[] {
    const ids = this.db
      .all<{ id: string }>(
        `WITH contacts AS (
           SELECT f.followee_id AS id
           FROM follows f JOIN users u ON u.id = f.followee_id
           WHERE f.follower_id = :v AND f.status = 'accepted' AND u.is_private = 0 AND u.deleted_at IS NULL
         ), candidates AS (
           SELECT f.follower_id AS id, 100 AS score
           FROM follows f WHERE f.followee_id = :v AND f.status = 'pending'
           UNION ALL
           SELECT f.followee_id, 10
           FROM follows f JOIN contacts other ON other.id = f.follower_id
           WHERE f.status = 'accepted'
           UNION ALL
           SELECT candidate.user_id, 2
           FROM chat_members mine JOIN chats c ON c.id = mine.chat_id
           JOIN chat_members candidate ON candidate.chat_id = c.id AND candidate.hidden = 0
           WHERE mine.user_id = :v AND mine.hidden = 0 AND c.type = 'group' AND c.deleted_at IS NULL
             AND c.space_id IS NULL
             AND EXISTS (SELECT 1 FROM chat_members friend JOIN contacts ON contacts.id = friend.user_id WHERE friend.chat_id = c.id AND friend.hidden = 0)
             AND EXISTS (
               SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.sender_id = candidate.user_id
                 AND m.deleted_at IS NULL AND m.kind NOT IN ('system', 'encrypted') AND m.created_at >= :cutoff
                 AND (m.expires_at IS NULL OR m.expires_at > :now)
                 AND NOT EXISTS (SELECT 1 FROM message_hidden h WHERE h.message_id = m.id AND h.user_id = :v)
             )
         )
         SELECT u.id FROM candidates c JOIN users u ON u.id = c.id
         WHERE u.id != :v AND u.deleted_at IS NULL AND u.searchable = 1 AND u.is_system = 0
           AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = :v AND f.followee_id = u.id)
           AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = :v AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = :v))
         GROUP BY u.id ORDER BY sum(c.score) DESC, u.created_at DESC, u.id
         LIMIT :limit`,
        { v: viewerId, limit, now: Date.now(), cutoff: Date.now() - 30 * 86400_000 },
      )
      .map((r) => r.id);
    const map = this.repo.summaries(ids);
    return ids.map((id) => map.get(id)!).filter(Boolean);
  }

  // ─── Чёрный список и скрытие ──────────────────────────────────────────────

  block(userId: string, targetId: string): void {
    if (userId === targetId) throw badRequest('Нельзя заблокировать себя');
    if (targetId === SYSTEM_USER_ID) throw badRequest('Служебный аккаунт Sunnet заблокировать нельзя');
    this.requireUser(targetId);
    this.db.tx(() => {
      this.db.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (:a, :b, :now)', {
        a: userId,
        b: targetId,
        now: Date.now(),
      });
      // Подписки в обе стороны снимаются — и учитываются в статистике как отписки
      for (const [a, b] of [[userId, targetId], [targetId, userId]] as const) {
        const r = this.db.run("DELETE FROM follows WHERE follower_id = :a AND followee_id = :b AND status = 'accepted'", { a, b });
        if (r.changes) bumpStat(this.db, 'followers_lost', b);
      }
      this.db.run(
        'DELETE FROM follows WHERE (follower_id = :a AND followee_id = :b) OR (follower_id = :b AND followee_id = :a)',
        { a: userId, b: targetId },
      );
      // Заодно — «колокольчик» и «Близкие друзья» в обе стороны
      this.db.run('DELETE FROM post_subscriptions WHERE (user_id = :a AND author_id = :b) OR (user_id = :b AND author_id = :a)', { a: userId, b: targetId });
      this.db.run('DELETE FROM close_friends WHERE (owner_id = :a AND friend_id = :b) OR (owner_id = :b AND friend_id = :a)', { a: userId, b: targetId });
    });
  }

  unblock(userId: string, targetId: string): void {
    this.db.run('DELETE FROM blocks WHERE blocker_id = :a AND blocked_id = :b', { a: userId, b: targetId });
  }

  mute(userId: string, targetId: string, on: boolean): void {
    if (userId === targetId) throw badRequest('Нельзя скрыть себя');
    if (on) {
      this.requireUser(targetId);
      this.db.run('INSERT OR IGNORE INTO mutes (muter_id, muted_id, created_at) VALUES (:a, :b, :now)', {
        a: userId,
        b: targetId,
        now: Date.now(),
      });
    } else {
      this.db.run('DELETE FROM mutes WHERE muter_id = :a AND muted_id = :b', { a: userId, b: targetId });
    }
  }

  listRelations(userId: string, which: 'blocks' | 'mutes'): UserSummary[] {
    const sql =
      which === 'blocks'
        ? 'SELECT blocked_id AS id FROM blocks WHERE blocker_id = :u ORDER BY created_at DESC'
        : 'SELECT muted_id AS id FROM mutes WHERE muter_id = :u ORDER BY created_at DESC';
    const ids = this.db.all<{ id: string }>(sql, { u: userId }).map((r) => r.id);
    const map = this.repo.summaries(ids);
    return ids.map((id) => map.get(id)!).filter(Boolean);
  }

  /** Свободное имя: если занято — добавляет случайные цифры, пока не найдётся свободное. */
  freeUsername(wanted: string, exceptId?: string): string {
    for (let i = 0, name = wanted; i < 40; i++) {
      try {
        this.assertUsernameFree(name, exceptId);
        return name;
      } catch {
        const tail = String(randomInt(10, 10 ** Math.min(2 + Math.floor(i / 8), 6)));
        name = `${wanted.slice(0, LIMITS.usernameMax - tail.length)}${tail}`;
      }
    }
    throw conflict('Это имя уже занято', { username: 'Это имя уже занято' });
  }

  assertUsernameFree(username: string, exceptId?: string): void {
    const row = this.db.get<{ id: string }>('SELECT id FROM users WHERE username = :u', { u: username });
    if (row && row.id !== exceptId) throw conflict('Это имя уже занято', { username: 'Это имя уже занято' });
    const chat = this.db.get('SELECT 1 FROM chats WHERE handle = :u', { u: username });
    const community = this.db.get('SELECT 1 FROM communities WHERE slug = :u', { u: username });
    if (chat || community) throw conflict('Это имя уже занято', { username: 'Это имя уже занято' });
  }
}

/** Сегодня день рождения (по Москве; 29 февраля в невисокосный год — 28-го). */
export function isBirthdayToday(birthDate: string | null, now = new Date()): boolean {
  if (!birthDate) return false;
  return birthDate.slice(5) === birthdayKey(now) || (birthDate.slice(5) === '02-29' && birthdayKey(now) === '02-28' && !isLeap(now));
}

/** «ММ-ДД» сегодняшней даты по Москве. */
export function birthdayKey(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('month')}-${get('day')}`;
}

function isLeap(now: Date): boolean {
  const y = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Moscow', year: 'numeric' }).format(now));
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}
