import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Eye, UserX, VolumeX } from 'lucide-react';
import type { UserSummary } from '@omni/shared';
import { api } from '../../shared/api/client';
import { Button, SettingRow, Switch, UserRow } from '../../shared/ui';
import { AudienceSelect, Panel, SettingsPage, usePrivacy } from './common';

type Section = 'profile' | 'messages' | 'last-seen' | 'interactions' | 'phone';

/** Вся конфиденциальность на одном экране; ссылка из меню прокручивает к своей группе. */
export function PrivacySettings({ section }: { section: Section }) {
  const { privacy, update } = usePrivacy();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (section !== 'profile') root.current?.querySelector(`[data-group="${section}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [section]);
  const toggle = (key: 'isPrivate' | 'showInSearch' | 'readReceipts' | 'allowTagging', title: string) => (
    <SettingRow title={title} control={<Switch checked={!!privacy[key]} onChange={(v) => update({ [key]: v })} label={title} />} />
  );
  return (
    <SettingsPage title="Конфиденциальность" icon={<Eye size={22} />}>
      <div ref={root}>
        <div data-group="messages">
          <Panel title="Сообщения">
            <AudienceSelect value={privacy.whoCanMessage} onChange={(v) => update({ whoCanMessage: v })} label="Кто может писать мне" />
            {toggle('readReceipts', 'Отчёты о прочтении')}
          </Panel>
        </div>
        <div data-group="profile">
          <Panel title="Профиль">
            {toggle('isPrivate', 'Закрытый профиль')}
            {toggle('showInSearch', 'Показывать меня в поиске')}
            <AudienceSelect value={privacy.showFollowers ?? 'everyone'} onChange={(v) => update({ showFollowers: v })} label="Кто видит подписчиков и подписки" />
            <AudienceSelect value={privacy.showReposts ?? 'everyone'} onChange={(v) => update({ showReposts: v })} label="Кто видит мои репосты" />
          </Panel>
        </div>
        <div data-group="last-seen">
          <Panel title="В сети">
            <AudienceSelect value={privacy.lastSeenVisibility} onChange={(v) => update({ lastSeenVisibility: v })} label="Кто видит время захода" />
          </Panel>
        </div>
        <div data-group="phone">
          <Panel title="Номер телефона">
            <AudienceSelect value={privacy.showPhone ?? 'nobody'} onChange={(v) => update({ showPhone: v })} label="Кто видит мой номер" />
            <AudienceSelect value={privacy.findByPhone ?? 'everyone'} onChange={(v) => update({ findByPhone: v })} label="Кто может найти меня по номеру" />
          </Panel>
        </div>
        <div data-group="interactions">
          <Panel title="Публикации">
            <AudienceSelect value={privacy.whoCanComment} onChange={(v) => update({ whoCanComment: v })} label="Кто может комментировать" />
            {toggle('allowTagging', 'Упоминания через @')}
          </Panel>
        </div>
      </div>
    </SettingsPage>
  );
}

export function RelationsList({ which }: { which: 'blocks' | 'mutes' }) {
  const q = useQuery({ queryKey: ['relations', which], queryFn: () => api.get<{ items: UserSummary[] }>(`/me/${which}`) });
  const undo = async (u: UserSummary) => {
    await api.del(`/users/${u.id}/${which === 'blocks' ? 'block' : 'mute'}`);
    void q.refetch();
  };
  return (
    <SettingsPage
      title={which === 'blocks' ? 'Чёрный список' : 'Скрытые авторы'}
      subtitle={which === 'blocks' ? 'Заблокированные не могут писать вам, видеть ваши публикации и подписываться' : 'Их публикации не показываются в ваших лентах; они об этом не узнают'}
      icon={which === 'blocks' ? <UserX size={22} /> : <VolumeX size={22} />}
    >
      <Panel>
        {q.data?.items.map((u) => (
          <UserRow
            key={u.id}
            user={u}
            action={
              <Button size="sm" variant="secondary" onClick={() => void undo(u)}>
                {which === 'blocks' ? 'Разблокировать' : 'Показывать'}
              </Button>
            }
          />
        ))}
      </Panel>
    </SettingsPage>
  );
}
