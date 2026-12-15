import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { browserSupportsWebAuthn, startRegistration, type PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser';
import { Fingerprint, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../../shared/api/client';
import { fullDate } from '../../shared/lib/format';
import { toast } from '../../shared/stores/ui';
import { Button, ErrorState, Input, ListSkeleton, PasswordInput } from '../../shared/ui';
import { Panel, SettingsPage } from './common';

type Key = { id: string; label: string; createdAt: number; lastUsedAt: number | null };

export function PasskeySettings() {
  const [password, setPassword] = useState('');
  const [label, setLabel] = useState('');
  const keys = useQuery({ queryKey: ['passkeys'], queryFn: () => api.get<{ items: Key[] }>('/me/passkeys') });
  const change = useMutation({
    mutationFn: async (remove?: string) => {
      if (remove) return api.del('/me/passkeys', { id: remove, password });
      const { challengeId, options } = await api.post<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }>('/me/passkeys/options', { password });
      const response = await startRegistration({ optionsJSON: options });
      return api.post('/me/passkeys/verify', { challengeId, response, label });
    },
    onSuccess: () => {
      setPassword('');
      setLabel('');
      void keys.refetch();
    },
    onError: (error) => {
      if (!(error instanceof Error && error.name === 'NotAllowedError')) toast({ text: errorMessage(error), kind: 'error' });
    },
  });
  return (
    <SettingsPage title="Ключи доступа">
      <Panel title="Устройства">
        {keys.isLoading && <ListSkeleton rows={2} />}
        {keys.isError && <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />}
        {keys.data?.items.map((key) => (
          <div key={key.id} className="list-item">
            <Fingerprint size={20} />
            <div className="list-item__body">
              <b>{key.label}</b>
              <div className="list-item__sub">Добавлен {fullDate(new Date(key.createdAt).toISOString())}</div>
            </div>
            <Button size="sm" variant="ghost" icon={<Trash2 size={16} />} disabled={!password || change.isPending} onClick={() => change.mutate(key.id)}>Убрать</Button>
          </div>
        ))}
      </Panel>
      <Panel title="Управление ключами">
        <PasswordInput label="Текущий пароль" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" />
        <Input label="Название нового ключа" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} placeholder="Ключ доступа" />
        <Button disabled={!password || !browserSupportsWebAuthn()} loading={change.isPending} icon={<Fingerprint size={18} />} onClick={() => change.mutate(undefined)}>Добавить ключ доступа</Button>
      </Panel>
    </SettingsPage>
  );
}
