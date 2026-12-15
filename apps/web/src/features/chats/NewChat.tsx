import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Lock, Megaphone, MessageCircle, Users, X } from 'lucide-react';
import { SECRET_TTL_OPTIONS, type ChatSummary, type UserSummary } from '@omni/shared';
import { api, ApiError, errorMessage } from '../../shared/api/client';
import { qk, queryClient } from '../../shared/api/query';
import { getIdentity, isE2ESupported, registerDevice } from '../../shared/crypto/e2e';
import { toast } from '../../shared/stores/ui';
import { Avatar, Button, Input, Notice } from '../../shared/ui';
import { UserPicker } from './dialogs';
import { DetailHead } from './DetailHead';

const KINDS = {
  direct: { title: 'Новый чат', icon: <MessageCircle size={28} /> },
  group: { title: 'Новая группа', icon: <Users size={28} /> },
  channel: { title: 'Новый канал', icon: <Megaphone size={28} /> },
  secret: { title: 'Секретный чат', icon: <Lock size={28} /> },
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
  return (
    <div className="col gap-4">
      <Input label="Название группы" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={128} autoFocus />
      {members.length > 0 && (
        <div className="user-pick">
          {members.map((m) => (
            <button key={m.id} className="chip" onClick={() => setMembers((l) => l.filter((x) => x.id !== m.id))}>
              <Avatar src={m.avatarUrl} name={m.displayName} id={m.id} size={20} /> {m.displayName} <X size={14} />
            </button>
          ))}
        </div>
      )}
      <div className="field__label">Участники</div>
      <UserPicker multiple picked={members.map((m) => m.id)} onPick={(u) => setMembers((l) => (l.some((x) => x.id === u.id) ? l.filter((x) => x.id !== u.id) : [...l, u]))} />
      <Button size="lg" disabled={!title.trim()} loading={create.isPending} onClick={() => create.mutate()}>
        Создать группу{members.length ? ` (${members.length + 1})` : ''}
      </Button>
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
    <div className="col gap-4">
      <Input label="Название канала" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={128} autoFocus error={fields.title} />
      <Input
        label="Адрес канала"
        value={handle}
        onChange={(event) => setHandle(event.target.value.toLowerCase().replace(/^@/, ''))}
        placeholder="@sunnet_news"
        hint="Латинские буквы, цифры и подчёркивание"
        maxLength={32}
        error={fields.handle}
      />
      <Button size="lg" disabled={!title.trim() || handle.length < 3} loading={create.isPending} onClick={() => create.mutate()}>
        Создать канал
      </Button>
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
        <div className="page chat-create">
          <header className="chat-create__heading">
            <span className="chat-create__icon">{meta.icon}</span>
            <h1>{meta.title}</h1>
          </header>
          {k === 'direct' && <DirectForm />}
          {k === 'group' && <GroupForm />}
          {k === 'channel' && <ChannelForm />}
          {k === 'secret' && <SecretForm />}
        </div>
      </div>
    </div>
  );
}
