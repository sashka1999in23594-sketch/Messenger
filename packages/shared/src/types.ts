/**
 * Типы ответов API (DTO). Это публичный контракт между сервером и клиентами
 * (веб, будущие мобильные/десктоп-приложения). Меняйте его осторожно:
 * добавлять поля можно, удалять и переименовывать — только с версионированием API.
 */
import type {
  Audience,
  ChatRole,
  ChatType,
  MediaKind,
  PostKind,
  Visibility,
} from './constants.js';

export type ID = string;
/** ISO 8601 в UTC */
export type ISODate = string;

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

// ─── Пользователи ───────────────────────────────────────────────────────────

export interface UserSummary {
  id: ID;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  verified: boolean;
  /** Служебный аккаунт Sunnet */
  system?: boolean;
  /** Администратор Sunnet — у имени показывается отдельный значок */
  admin?: boolean;
  /** Владелец площадки — отдельный значок помимо админского */
  owner?: boolean;
  firstTester?: boolean;
}

export interface Relationship {
  following: boolean;
  followedBy: boolean;
  /** Отправлен запрос на подписку (закрытый профиль) */
  requested: boolean;
  blocked: boolean;
  blockedBy: boolean;
  muted: boolean;
}

export interface UserProfile extends UserSummary {
  bio: string;
  website: string | null;
  location: string | null;
  bannerUrl: string | null;
  isPrivate: boolean;
  createdAt: ISODate;
  stats: { followers: number; following: number; posts: number };
  /** null — это ваш собственный профиль */
  relationship: Relationship | null;
  /** Видимость зависит от настроек приватности владельца */
  presence: Presence | null;
  /** Можно ли смотреть посты (закрытый профиль без подписки — нельзя) */
  canViewContent: boolean;
  canMessage: boolean;
  status: UserStatus | null;
  links: ProfileLink[];
  pinnedPostId: ID | null;
  /** Номер телефона, если владелец разрешил его показывать */
  phone: string | null;
  /** Ваши подписки, которые тоже подписаны на этого человека */
  mutualFollowers: { count: number; sample: UserSummary[] };
  /** Вы получаете уведомления о его новых публикациях («колокольчик») */
  subscribed: boolean;
  /** Он в вашем списке «Близкие друзья» */
  closeFriend: boolean;
  /** Кольцо историй вокруг аватара: есть непросмотренные / все просмотрены / нет историй */
  storyRing: 'unseen' | 'seen' | null;
}

/** Статус рядом с именем: эмодзи + короткий текст, можно на время. */
export interface UserStatus {
  emoji: string;
  text: string;
  until: ISODate | null;
}

export interface ProfileLink {
  title: string;
  url: string;
}

export interface Presence {
  online: boolean;
  lastSeenAt: ISODate | null;
}

export interface PrivacySettings {
  isPrivate: boolean;
  whoCanMessage: Audience;
  whoCanComment: Audience;
  showFollowers: Audience;
  showReposts: Audience;
  lastSeenVisibility: Audience;
  readReceipts: boolean;
  showInSearch: boolean;
  allowTagging: boolean;
  /** Кто может найти меня по номеру телефона */
  findByPhone: Audience;
  /** Кто видит мой номер в профиле */
  showPhone: Audience;
}

export interface NotificationSettings {
  messages: boolean;
  mentions: boolean;
  replies: boolean;
  likes: boolean;
  follows: boolean;
  reposts: boolean;
  communities: boolean;
  security: boolean;
  /** Новые публикации авторов с «колокольчиком» */
  subscriptions: boolean;
  /** Реакции на ваши истории */
  stories: boolean;
  showPreviews: boolean;
}

export interface Me extends UserSummary {
  role: 'user' | 'moderator' | 'admin';
  /** Владелец платформы — только у него консоль администратора */
  owner?: boolean;
  bio: string;
  website: string | null;
  location: string | null;
  bannerUrl: string | null;
  createdAt: ISODate;
  /** Включён хотя бы один второй фактор */
  twoFactorEnabled: boolean;
  twoFactor: { totp: boolean; email: boolean };
  email: string | null;
  emailVerified: boolean;
  phone: string | null;
  emailPrefs: EmailPrefs;
  /** Пройдено ли знакомство с приложением после регистрации */
  onboarded: boolean;
  /** Дата рождения ГГГГ-ММ-ДД (видна только вам) */
  birthDate: string | null;
  gender: Gender | null;
  /** Подсказка к паролю (видна только вам) */
  passwordHint: string | null;
  /** Сегодня ваш день рождения */
  birthdayToday: boolean;
  privacy: PrivacySettings;
  notifications: NotificationSettings;
  counters: Counters;
  status: UserStatus | null;
  links: ProfileLink[];
  pinnedPostId: ID | null;
}

export type Gender = 'male' | 'female' | 'unspecified';

/** Шаги входа: код → пароль (→ код из приложения), сброс пароля — два кода → новый пароль. */
export type AuthFlowStep = 'code' | 'password' | 'totp' | 'reset_codes' | 'reset_password';

/** Состояние пошагового входа (ответ на каждый шаг, пока вход не завершён). */
export interface AuthFlowState {
  status: 'step';
  /** Токен попытки входа — передаётся в следующих шагах */
  flow: string;
  step: AuthFlowStep;
  /** Замаскированная почта, куда ушёл код */
  emailHint: string | null;
  emailSent: boolean;
  /** Код отправлен в чат Sunnet */
  accountSent: boolean;
  /** Через сколько секунд можно отправить снова; null — повтор недоступен */
  resendIn: number | null;
  /** Лимит кодов на почту исчерпан — можно отправить только в чат Sunnet */
  limited: boolean;
  /** Через сколько секунд снова можно получить код на почту */
  limitResetIn: number | null;
  /** Для сброса пароля нужен ещё и код из чата Sunnet */
  needsAccountCode: boolean;
  /** Кто входит — показывается после проверки кода */
  user: UserSummary | null;
  hasHint: boolean;
}

export type AuthFlowResult = AuthFlowState | { status: 'ok'; me: Me };

/** Состояние регистрации: код на почту → данные профиля. */
export interface SignupState {
  flow: string;
  step: 'email_code' | 'details';
  emailHint: string;
  resendIn: number | null;
  limited: boolean;
  limitResetIn: number | null;
}

export interface QrLoginStart {
  /** Токен в QR-коде: ссылка ${origin}/qr/${token} */
  token: string;
  /** Секрет только этого устройства — для опроса статуса */
  secret: string;
  expiresAt: ISODate;
}

export type QrLoginPoll =
  | { status: 'pending' | 'rejected' | 'expired' }
  | { status: 'approved'; state: AuthFlowState };

/** Что видит вошедшее устройство перед подтверждением входа по QR. */
export interface QrLoginInfo {
  device: string;
  os: string;
  browser: string;
  ip: string;
  createdAt: ISODate;
}

/** Какие письма присылать на почту. */
export interface EmailPrefs {
  /** Вход с нового устройства */
  loginAlerts: boolean;
  /** Смена пароля, почты, настроек 2FA */
  securityAlerts: boolean;
  /** Упоминания и ответы, пока вы не в сети */
  mentions: boolean;
  /** Еженедельная сводка */
  digest: boolean;
}

/** Публичные настройки сервера для экрана входа. */
export interface AuthConfig {
  mail: {
    /** Письма реально отправляются */
    enabled: boolean;
    /** Режим разработки: письма складываются в тестовый ящик */
    dev: boolean;
  };
  /** Публичное демо с готовыми аккаунтами */
  demo: boolean;
}

/** Письмо из тестового ящика (только в режиме разработки). */
export interface DevMail {
  id: string;
  to: string;
  subject: string;
  text: string;
  createdAt: ISODate;
}

export interface Counters {
  unreadChats: number;
  /** Каналы с новыми постами */
  unreadChannels: number;
  unreadNotifications: number;
  followRequests: number;
}

// ─── Безопасность ───────────────────────────────────────────────────────────

export interface SessionInfo {
  id: ID;
  deviceName: string;
  userAgent: string;
  ip: string;
  createdAt: ISODate;
  lastSeenAt: ISODate;
  current: boolean;
}

export interface SecurityEvent {
  id: ID;
  type: string;
  ip: string;
  userAgent: string;
  createdAt: ISODate;
  details: Record<string, unknown> | null;
}

export interface TotpSetup {
  secret: string;
  otpauthUrl: string;
}

export interface DeviceKey {
  deviceId: string;
  userId: ID;
  publicKey: string;
  algorithm: 'ECDH-P256';
  createdAt: ISODate;
}

export type TwoFactorMethod = 'totp' | 'email';

export type LoginResult =
  | { status: 'ok'; me: Me }
  | {
      status: 'two_factor_required';
      challengeId: string;
      methods: TwoFactorMethod[];
      /** Замаскированный адрес, куда отправлен код: s***a@gmail.com */
      emailHint: string | null;
      emailSent: boolean;
    };

// ─── Медиа ──────────────────────────────────────────────────────────────────

export interface MediaItem {
  id: ID;
  kind: MediaKind;
  url: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  posterUrl: string | null;
  name: string | null;
  /** Форма звуковой волны голосового сообщения: 0–255, до 100 значений */
  waveform: number[] | null;
  /** Ключ зашифрованного вложения: приходит внутри сообщения, серверу неизвестен */
  seal?: string;
}

// ─── Чаты ───────────────────────────────────────────────────────────────────

export interface MessagePreview {
  id: ID;
  senderId: ID | null;
  senderName: string | null;
  kind: Message['kind'];
  text: string | null;
  createdAt: ISODate;
  sealed?: SealedMessage | null;
}

export interface ChatSummary {
  id: ID;
  type: ChatType;
  /** Непрочитанные упоминания вас (@) */
  unreadMentions: number;
  /** Медленный режим: пауза между сообщениями участника, секунды */
  slowModeSec: number;
  /** Автоудаление новых сообщений, секунды (0 — выключено) */
  ttlSeconds: number;
  title: string;
  description: string;
  avatarUrl: string | null;
  /** Собеседник — для личных и секретных чатов */
  peer: UserSummary | null;
  handle: string | null;
  isPublic: boolean;
  /** В канале можно комментировать посты */
  commentsEnabled: boolean;
  /** Чат внутри компании или сообщества */
  spaceId: ID | null;
  memberCount: number;
  role: ChatRole | null;
  lastMessage: MessagePreview | null;
  unreadCount: number;
  /** seq последнего прочитанного вами сообщения */
  lastReadSeq: number;
  /** seq, до которого собеседник прочитал (для галочек «прочитано») */
  peerReadSeq: number;
  pinned: boolean;
  deleteAfter?: ISODate | null;
  canReclaim?: boolean;
  archived: boolean;
  mutedUntil: ISODate | null;
  pinnedMessage: MessagePreview | null;
  secret: SecretChatInfo | null;
  /** Чат принимает только сообщения, зашифрованные на устройстве */
  e2ee: boolean;
  /** Служебный чат Sunnet: нельзя удалить, писать в него нельзя */
  system: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface SecretChatInfo {
  initiatorId: ID;
  /** Ключи устройств участников: userId → deviceId */
  devices: Record<ID, string>;
  ttlSeconds: number;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
}

/** Устройство в сквозном шифровании: ключ личности неизменен, по нему проверяются подписи */
export interface E2eeDevice {
  deviceId: string;
  userId: ID;
  identityKey: string;
  registrationId: number;
}
export interface E2eeBundle extends E2eeDevice {
  signedPreKey: { keyId: number; publicKey: string; signature: string };
  preKey: { keyId: number; publicKey: string } | null;
}
/** Ключ сообщения для одного устройства: 3 — первое сообщение сессии (X3DH), 1 — обычное (Double Ratchet) */
export interface E2eeEnvelope {
  deviceId: string;
  type: 1 | 3;
  body: string;
  /** Конверт прислало другое устройство того же человека (передача истории) */
  from?: string;
}
/** Сообщение, зашифрованное на устройстве отправителя (протокол Signal) */
export interface SealedPayload {
  v: 2;
  ciphertext: string;
  iv: string;
  senderDeviceId: string;
  /** Подпись ключом личности устройства отправителя */
  signature: string;
  keys: E2eeEnvelope[];
}
/** То же на чтение: конверты только для устройств получателя */
export interface SealedMessage extends SealedPayload {
  /** Публичный ключ личности устройства отправителя; сверяется с senderDeviceId (его отпечатком) */
  senderKey: string;
  chatId: ID;
  senderId: ID | null;
}

export interface EncryptedPayload {
  /** base64(AES-GCM ciphertext) */
  ciphertext: string;
  /** base64(12-байтный IV) */
  iv: string;
  senderDeviceId: string;
}

export interface Message {
  id: ID;
  chatId: ID;
  /** Монотонный номер сообщения внутри чата */
  seq: number;
  clientId: string | null;
  sender: UserSummary | null;
  kind: MessageKind;
  text: string | null;
  media: MediaItem[];
  /** Опрос (kind = 'poll') */
  poll: Poll | null;
  /** Звонок (kind = 'call') */
  call: CallInfo | null;
  /** Отправлено без звука — получатели не получают звук и всплывающее уведомление */
  silent: boolean;
  replyTo: MessagePreview | null;
  forwardedFrom: { chatId: ID | null; senderName: string } | null;
  reactions: ReactionSummary[];
  /** Старый секретный чат (один ключ на чат) */
  encrypted: EncryptedPayload | null;
  /** Сквозное шифрование: содержимое, которое расшифрует только устройство */
  sealed: SealedMessage | null;
  /** Проставляет клиент, если содержимое не открылось: ключа нет на этом устройстве, подпись неверна или данные повреждены */
  lock?: 'no-key' | 'bad-signature' | 'broken';
  editedAt: ISODate | null;
  deletedAt: ISODate | null;
  expiresAt: ISODate | null;
  createdAt: ISODate;
  /** Комментарий к посту канала: id поста */
  threadRootId: ID | null;
  /** Просмотры поста канала (null — не канал) */
  viewCount: number | null;
  /** Комментарии к посту канала */
  commentCount: number;
}

/**
 * Вид сообщения: обычный текст, медиа, голосовое, видео-кружок, опрос,
 * звонок, системное, зашифрованное (секретный чат).
 */
export type MessageKind = 'text' | 'media' | 'voice' | 'round' | 'poll' | 'call' | 'system' | 'encrypted';

export interface PollOption {
  id: ID;
  text: string;
  votes: number;
  /** Вы выбрали этот вариант */
  mine: boolean;
}

export interface Poll {
  id: ID;
  question: string;
  options: PollOption[];
  totalVoters: number;
  multiple: boolean;
  anonymous: boolean;
  /** Викторина: верный вариант виден после ответа или закрытия */
  quiz: boolean;
  correctOptionId: ID | null;
  closed: boolean;
  /** Вы уже проголосовали */
  voted: boolean;
  /** Несколько последних проголосовавших (только в открытых опросах) */
  recentVoters: UserSummary[];
}

export type CallStatus = 'ringing' | 'active' | 'ended' | 'missed' | 'declined' | 'busy' | 'cancelled' | 'failed';

export interface CallInfo {
  id: ID;
  chatId: ID;
  caller: UserSummary;
  callee: UserSummary;
  video: boolean;
  status: CallStatus;
  /** Длительность разговора, секунды */
  durationSec: number;
  createdAt: ISODate;
  answeredAt: ISODate | null;
  endedAt: ISODate | null;
}

/** Участник группового звонка: приглашён, в звонке, вышел, отказался или удалён организатором */
export type RoomMemberState = 'invited' | 'joined' | 'left' | 'declined' | 'removed';

/** Организатор (создал звонок), соорганизатор (те же права) или участник */
export type RoomRole = 'owner' | 'cohost' | 'member';

export interface RoomMember {
  user: UserSummary;
  state: RoomMemberState;
  role: RoomRole;
  invitedAt: ISODate;
  joinedAt: ISODate | null;
  /** Когда поднял руку (очередь — по времени), null — рука опущена */
  hand: ISODate | null;
  /** Организатор дал слово: можно включать микрофон, даже когда участникам нельзя */
  canSpeak: boolean;
}

/** Правила звонка — меняют организатор и соорганизаторы. */
export interface RoomSettings {
  /** Вход закрыт: новые не войдут, приглашать нельзя */
  locked: boolean;
  /** Участники могут включать микрофон */
  allowMic: boolean;
  allowCamera: boolean;
  /** Показывать экран, окна, фото и видео */
  allowScreen: boolean;
  allowChat: boolean;
  /** Участники могут приглашать людей */
  allowInvite: boolean;
  /** Закреплено для всех: id участника или «screen:<id>» — его показ экрана */
  spotlight: string | null;
}

/** Команды организатора, которые приходят участнику */
export type RoomControl = 'mute' | 'camera-off' | 'stop-screen' | 'lower-hand' | 'removed' | 'ended' | 'declined';

/** Групповой звонок до 50 человек: идёт, пока в нём есть хотя бы один участник. */
export interface CallRoom {
  id: ID;
  title: string | null;
  /** Звонок начат из личного чата — итог появится в переписке */
  chatId: ID | null;
  settings: RoomSettings;
  video: boolean;
  status: 'active' | 'ended';
  owner: UserSummary;
  members: RoomMember[];
  /** Длительность, секунды (у идущего — с начала до сейчас) */
  durationSec: number;
  createdAt: ISODate;
  endedAt: ISODate | null;
}

export interface ChatFolderInfo {
  id: ID;
  name: string;
  emoji: string;
  /** Какие типы чатов включать */
  includeTypes: ('direct' | 'groups' | 'channels' | 'secret' | 'saved')[];
  /** Отдельно выбранные чаты */
  includeChatIds: ID[];
  excludeMuted: boolean;
  excludeRead: boolean;
  excludeArchived: boolean;
  unreadCount: number;
}

export interface ChatInvite {
  token: string;
  url: string;
  title: string;
  creator: UserSummary | null;
  expiresAt: ISODate | null;
  usageLimit: number | null;
  uses: number;
  revoked: boolean;
  createdAt: ISODate;
}

export interface InvitePreview {
  token: string;
  chat: { id: ID; type: ChatType; title: string; description: string; avatarUrl: string | null; memberCount: number };
  /** Вы уже участник */
  isMember: boolean;
}

export interface ScheduledMessage {
  id: ID;
  chatId: ID;
  text: string | null;
  media: MediaItem[];
  kind: MessageKind;
  silent: boolean;
  sealed: SealedMessage | null;
  sendAt: ISODate;
  createdAt: ISODate;
}

export interface MessageSearchHit {
  message: Message;
  chat: { id: ID; type: ChatType; title: string; avatarUrl: string | null };
}

export interface ChatMember {
  user: UserSummary;
  role: ChatRole;
  joinedAt: ISODate;
}

// ─── Контент: посты, видео, клипы, фото ─────────────────────────────────────

export interface PostStats {
  likes: number;
  dislikes: number;
  comments: number;
  reposts: number;
  views: number;
}

export interface PostViewerState {
  liked: boolean;
  disliked: boolean;
  bookmarked: boolean;
  reposted: boolean;
  watchLater: boolean;
}

export interface Post {
  id: ID;
  kind: PostKind;
  author: UserSummary;
  title: string | null;
  text: string;
  media: MediaItem[];
  hashtags: string[];
  visibility: Visibility;
  community: { id: ID; slug: string; name: string } | null;
  /** Репост или цитата (если text не пустой) */
  repostOf: Post | null;
  repostedBy?: UserSummary;
  commentsDisabled: boolean;
  stats: PostStats;
  viewer: PostViewerState;
  /** Закреплён в профиле автора (только во вкладке профиля) */
  pinned?: boolean;
  /** Премьера: видео откроется всем одновременно в это время */
  premiereAt: ISODate | null;
  /** Вы просили напомнить о премьере */
  premiereReminder?: boolean;
  createdAt: ISODate;
  editedAt: ISODate | null;
}

export interface Comment {
  id: ID;
  postId: ID;
  parentId: ID | null;
  author: UserSummary;
  text: string;
  likes: number;
  liked: boolean;
  replyCount: number;
  createdAt: ISODate;
  editedAt: ISODate | null;
  deleted: boolean;
}

export type StoryAudience = 'all' | 'close';

export interface Story {
  id: ID;
  author: UserSummary;
  media: MediaItem;
  text: string | null;
  createdAt: ISODate;
  expiresAt: ISODate;
  /** Срок истёк — история видна только в архиве и «Актуальном» */
  expired: boolean;
  viewed: boolean;
  /** «Все подписчики» или только «Близкие друзья» */
  audience: StoryAudience;
  allowReplies: boolean;
  /** Ваша реакция на чужую историю */
  myReaction: string | null;
  /** Только для своих историй */
  viewCount: number | null;
  reactionCount: number | null;
}

export interface StoryViewerInfo {
  user: UserSummary;
  reaction: string | null;
  viewedAt: ISODate;
}

/** «Актуальное» в профиле — подборка историй, которая не исчезает. */
export interface StoryHighlight {
  id: ID;
  title: string;
  cover: MediaItem | null;
  count: number;
  createdAt: ISODate;
}

export interface PostDraft {
  id: ID;
  kind: PostKind;
  title: string | null;
  text: string;
  media: MediaItem[];
  visibility: Visibility;
  commentsDisabled: boolean;
  /** Запланированная публикация; null — обычный черновик */
  publishAt: ISODate | null;
  /** Почему не удалось опубликовать по расписанию */
  error: string | null;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** Список авторов со своей лентой (как списки в X). */
export interface UserList {
  id: ID;
  name: string;
  description: string;
  emoji: string;
  isPrivate: boolean;
  memberCount: number;
  owner: UserSummary;
  /** Есть ли в списке человек, о котором спрашивали (?memberOf=) */
  hasMember?: boolean;
  createdAt: ISODate;
}

/** Коллекция сохранённых публикаций. */
export interface Collection {
  id: ID;
  name: string;
  emoji: string;
  count: number;
  cover: MediaItem | null;
  /** Есть ли в коллекции публикация, о которой спрашивали (?postId=) */
  hasPost?: boolean;
  createdAt: ISODate;
}

export interface MutedWord {
  id: ID;
  word: string;
  until: ISODate | null;
  createdAt: ISODate;
}

export interface StoryDraft {
  id: ID;
  audience: StoryAudience;
  allowReplies: boolean;
  items: { media: MediaItem; text: string }[];
  updatedAt: ISODate;
}

export interface StoryGroup {
  author: UserSummary;
  stories: Story[];
  hasUnseen: boolean;
}

export interface Playlist {
  id: ID;
  title: string;
  description: string;
  isPublic: boolean;
  itemCount: number;
  cover: MediaItem | null;
  createdAt: ISODate;
}

export interface HistoryEntry {
  post: Post;
  viewedAt: ISODate;
  progressSec: number;
}

export interface Hashtag {
  tag: string;
  count: number;
}

// ─── Сообщества ─────────────────────────────────────────────────────────────

export interface Community {
  id: ID;
  slug: string;
  name: string;
  description: string;
  avatarUrl: string | null;
  visibility: 'public' | 'private';
  memberCount: number;
  postCount: number;
  role: 'owner' | 'moderator' | 'member' | null;
  createdAt: ISODate;
}

// ─── Уведомления ────────────────────────────────────────────────────────────

export type NotificationType =
  | 'follow'
  | 'follow_request'
  | 'follow_accepted'
  | 'like'
  | 'comment'
  | 'reply'
  | 'mention'
  | 'repost'
  | 'community_join'
  | 'new_post'
  | 'story_reaction'
  | 'space_invite'
  | 'security'
  | 'birthday'
  /** Сообщение из подключённого мессенджера или приложения Студии */
  | 'app_message';

export interface AppNotification {
  id: ID;
  type: NotificationType;
  actor: UserSummary | null;
  entityType: 'post' | 'comment' | 'user' | 'community' | 'session' | 'message' | 'call' | 'story' | 'space' | null;
  entityId: ID | null;
  /** Ссылка внутри приложения, куда ведёт уведомление */
  link: string | null;
  preview: string | null;
  readAt: ISODate | null;
  createdAt: ISODate;
}

// ─── Поиск ──────────────────────────────────────────────────────────────────

export interface SearchResults {
  users: UserSummary[];
  posts: Post[];
  chats: ChatSummary[];
  /** Открытые сообщества */
  spaces: SpaceSummary[];
  hashtags: Hashtag[];
}

export interface ChatBan {
  user: UserSummary;
  until: ISODate | null;
  createdAt: ISODate;
}

// ─── Компании и сообщества ──────────────────────────────────────────────────

/** company — по приглашению руководителя, роли и права; community — открытое или закрытое, много групп внутри */
export type SpaceKind = 'company' | 'community';

export interface SpaceSummary {
  id: ID;
  kind: SpaceKind;
  name: string;
  slug: string | null;
  description: string;
  avatarUrl: string | null;
  /** Открытое: найти и вступить может любой */
  isPublic: boolean;
  memberCount: number;
  ownerId: ID;
  /** Вы участник */
  joined: boolean;
  /** Ваши права (битовая маска SPACE_PERMS) */
  permissions: number;
  /** Чатов с непрочитанным */
  unreadRooms: number;
  createdAt: ISODate;
}

export interface SpaceRole {
  id: ID;
  name: string;
  color: string;
  permissions: number;
  position: number;
  /** Роль «Все участники»: есть у каждого, удалить нельзя */
  isDefault: boolean;
  memberCount: number;
}

export interface SpaceCategory {
  id: ID;
  name: string;
  position: number;
}

export interface SpaceRoom {
  chat: ChatSummary;
  categoryId: ID | null;
  position: number;
  /** Видят только эти роли (пусто — все участники) */
  roleIds: ID[];
  /** Вы в этом чате (в сообществах в группы вступают по желанию) */
  joined: boolean;
}

export interface SpaceDetails extends SpaceSummary {
  roles: SpaceRole[];
  categories: SpaceCategory[];
  rooms: SpaceRoom[];
  /** Ссылка-приглашение (видна тем, кто может приглашать) */
  inviteLink: string | null;
}

export interface SpaceMember {
  user: UserSummary;
  roleIds: ID[];
  isOwner: boolean;
  joinedAt: ISODate;
}

export interface SpaceInvite {
  id: ID;
  space: Pick<SpaceSummary, 'id' | 'kind' | 'name' | 'avatarUrl' | 'memberCount'>;
  inviter: UserSummary | null;
  user: UserSummary | null;
  createdAt: ISODate;
}

// ─── Статистика ─────────────────────────────────────────────────────────────

/** Ряды по дням: значения выровнены по массиву days (UTC, «2026-10-17»). */
export interface ChannelStats {
  chat: Pick<ChatSummary, 'id' | 'title' | 'avatarUrl' | 'handle' | 'memberCount' | 'role'>;
  /** Подписчиков на конец каждого дня */
  subscribers: number[];
  joins: number[];
  leaves: number[];
  /** Просмотры постов за день (каждый человек — один раз на пост) */
  views: number[];
  /** Постов за период */
  posts: number;
}

export interface ChannelPostStat {
  id: ID;
  text: string | null;
  kind: Message['kind'];
  viewCount: number;
  commentCount: number;
  reactions: number;
  createdAt: ISODate;
}

export interface StatsOverview {
  days: string[];
  followers: { total: number; series: number[]; gained: number[]; lost: number[] };
  profileViews: { series: number[]; total: number; previousTotal: number };
  channels: ChannelStats[];
  calls: { total: number; missed: number; minutes: number; perDay: number[] };
}

export interface ChannelStatsDetails extends ChannelStats {
  days: string[];
  topPosts: ChannelPostStat[];
}

// ─── Прямые эфиры и премьеры ────────────────────────────────────────────────

export interface LiveStream {
  id: ID;
  owner: UserSummary;
  title: string;
  description: string;
  status: 'live' | 'ended';
  /** Зрителей сейчас */
  viewers: number;
  peakViewers: number;
  totalViewers: number;
  /** Запись эфира, опубликованная как видео */
  recordingPostId: ID | null;
  startedAt: ISODate;
  endedAt: ISODate | null;
}

export interface LiveChatMessage {
  id: ID;
  user: UserSummary;
  text: string;
  createdAt: ISODate;
}
