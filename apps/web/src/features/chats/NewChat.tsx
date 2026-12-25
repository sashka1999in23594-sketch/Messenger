import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { SECRET_TTL_OPTIONS, type ChatSummary, type UserSummary } from '@omni/shared';
import { api, ApiError, errorMessage } from '../../shared/api/client';
import { qk, queryClient } from '../../shared/api/query';
import { getIdentity, isE2ESupported, registerDevice } from '../../shared/crypto/e2e';
import { toast } from '../../shared/stores/ui';
import { Avatar, Button, Input, Notice } from '../../shared/ui';
import { UserPicker } from './dialogs';
import { DetailHead } from './DetailHead';
import { JournalCover } from './journal';
import { useMe } from '../../shared/stores/session';
import './journal.css';

const KINDS = {
  direct: { title: 'Новый чат' },
  group: { title: 'Новая группа' },
  channel: { title: 'Новый канал' },
  secret: { title: 'Секретный чат' },
} as const;

function useOpen() {
  const navigate = useNavigate();
  return (c: ChatSummary) => {
    void queryClient.invalidateQueries({ queryKey: qk.chatsAll });
    queryClient.setQueryData(qk.chat(c.id), c);
    navigate(`/${c.type === 'channel' ? 'channels' : 'chats'}/${c.id}`, { replace: true });
  };
}

function DirectForm() {
  const open = useOpen();
  const start = useMutation({
    mutationFn: (u: UserSummary) => api.post<ChatSummary>('/chats/direct', { userId: u.id }),
    onSuccess: open,
    onError: (e) => toast({ text: errorMessage(e), kind: 'error' }),
  });
  return <UserPicker onPick={(u) => start.mutate(u)} />;
}

function GroupForm() {
  const open = useOpen();
  const me = useMe();
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<UserSummary[]>([]);
  const create = useMutation({
    mutationFn: () => api.post<ChatSummary & { skipped: string[] }>('/chats/group', { title, memberIds: members.map((m) => m.id) }),
    onSuccess: (c) => {
      if (c.skipped.length) toast(`Не удалось добавить ${c.skipped.length}: их настройки приватности не позволяют`);
      open(c);
    },
    onError: (e) => toast({ text: errorMessage(e), kind: 'error' }),
  });
  const toggle = (u: UserSummary) => setMembers((l) => (l.some((x) => x.id === u.id) ? l.filter((x) => x.id !== u.id) : [...l, u]));
  return (
    <div className="maker maker--split reveal">
      <h1>Новая группа</h1>
      <div className="circle-preview">
        <div className="circle-preview__faces">
          {[me, ...members].slice(0, 12).map((m) => (
            <Avatar key={m.id} src={m.avatarUrl} name={m.displayName} id={m.id} size={members.length > 5 ? 58 : 76} />
          ))}
        </div>
        <strong>{title.trim() || 'Название группы'}</strong>
      </div>
      <div className="maker__form">
        <input className="maker__title" placeholder="Название группы" aria-label="Название группы" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={128} autoFocus />
        <UserPicker multiple picked={members.map((m) => m.id)} onPick={toggle} />
        <Button size="lg" disabled={!title.trim()} loading={create.isPending} onClick={() => create.mutate()}>
          Создать группу{members.length ? ` (${members.length + 1})` : ''}
        </Button>
      </div>
    </div>
  );
}

function ChannelForm() {
  const open = useOpen();
  const [title, setTitle] = useState('');
  const [handle, setHandle] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const create = useMutation({
    mutationFn: () => api.post<ChatSummary>('/chats/channel', { title, handle }),
    onSuccess: open,
    onError: (e) => {
      if (e instanceof ApiError && e.fields) setFields(e.fields);
      toast({ text: errorMessage(e), kind: 'error' });
    },
  });
  return (
    <div className="maker maker--split reveal">
      <h1>Новый канал</h1>
      <JournalCover title={title.trim() || 'Название канала'} handle={handle || 'адрес_канала'} seed={title || 'канал'} />
      <div className="maker__form">
        <input className="maker__title" placeholder="Название канала" aria-label="Название канала" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={128} autoFocus />
        {fields.title && <span className="maker__error">{fields.title}</span>}
        <Input
          label="Адрес, по которому канал найдут"
          value={handle && `@${handle}`}
          onChange={(event) => {
            setFields({});
            setHandle(event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''));
          }}
          placeholder="@sunnet_news"
          maxLength={33}
          error={fields.handle}
        />
        <Button size="lg" disabled={!title.trim() || handle.length < 3} loading={create.isPending} onClick={() => create.mutate()}>
          Создать канал
        </Button>
      </div>
    </div>
  );
}

function SecretForm() {
  const open = useOpen();
  const [ttl, setTtl] = useState(0);
  const supported = isE2ESupported();
  const device = useQuery({ queryKey: ['device-id'], queryFn: async () => (await registerDevice()) ?? (await getIdentity()).deviceId, enabled: supported });
  const start = useMutation({
    mutationFn: (u: UserSummary) => api.post<ChatSummary>('/chats/secret', { userId: u.id, myDeviceId: device.data, ttlSeconds: ttl }),
    onSuccess: open,
    onError: (e) => toast({ text: errorMessage(e), kind: 'error' }),
  });
  if (!supported) return <Notice kind="danger">Этот браузер не поддерживает Web Crypto API — секретные чаты недоступны.</Notice>;
  return (
    <div className="col gap-4">
      <Notice icon={<Lock size={18} />}>
        Сообщения шифруются на вашем устройстве ключом, который знают только два участника. Сервер хранит лишь шифротекст и не может его прочитать. Чат будет доступен только на
        этом устройстве.
      </Notice>
      <label className="col" style={{ gap: 6 }}>
        <span className="field__label">Таймер самоуничтожения сообщений</span>
        <select className="select" value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
          {SECRET_TTL_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s === 0 ? 'Выключен' : s < 60 ? `${s} секунд` : s < 3600 ? `${s / 60} мин` : s < 86400 ? `${s / 3600} ч` : s < 604800 ? `${s / 86400} дн` : '1 неделя'}
            </option>
          ))}
        </select>
      </label>
      <div className="field__label">Собеседник</div>
      <UserPicker onPick={(u) => device.data && start.mutate(u)} />
    </div>
  );
}

export function NewChatPage({ kind: fixed }: { kind?: keyof typeof KINDS }) {
  const { kind = 'direct' } = useParams();
  const k = fixed ?? ((kind in KINDS ? kind : 'direct') as keyof typeof KINDS);
  const meta = KINDS[k];
  return (
    <div className="chat-page">
      <DetailHead title={meta.title} />
      <div className="scroll">
        {k === 'group' && <GroupForm />}
        {k === 'channel' && <ChannelForm />}
        {k === 'direct' && (
          <div className="maker reveal">
            <h1>Кому напишем?</h1>
            <DirectForm />
          </div>
        )}
        {k === 'secret' && (
          <div className="maker">
            <h1>{meta.title}</h1>
            <SecretForm />
          </div>
        )}
      </div>
    </div>
  );
}
