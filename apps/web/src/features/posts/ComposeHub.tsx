/**
 * «Солнышко» — единое место для выкладывания, открывается окном (Sheet).
 * Четыре вкладки: Посты, Видео, Рилсы, Истории. На вкладке «Посты» сразу
 * редактор, остальные открывают свой раздел загрузки.
 */
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Clapperboard, Clock3, Film, X } from 'lucide-react';
import { Sheet } from '../misc/kit';
import { Button } from '../../shared/ui';
import { cn } from '../../shared/lib/format';
import { PostComposer } from './PostComposer';

type Tab = 'post' | 'video' | 'reel' | 'story';
const TABS: { id: Tab; label: string }[] = [
  { id: 'post', label: 'Посты' },
  { id: 'video', label: 'Видео' },
  { id: 'reel', label: 'Рилсы' },
  { id: 'story', label: 'Истории' },
];

function LaunchCard({ icon, title, text, action, onClick }: { icon: ReactNode; title: string; text: string; action: string; onClick: () => void }) {
  return (
    <div className="compose-hub__launch">
      <span className="compose-hub__launch-icon" aria-hidden>
        {icon}
      </span>
      <b>{title}</b>
      <span className="compose-hub__launch-text">{text}</span>
      <Button size="lg" onClick={onClick}>
        {action}
      </Button>
    </div>
  );
}

export function ComposeHub({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('post');
  const navigate = useNavigate();
  const goto = (path: string) => {
    onClose();
    navigate(path);
  };
  return (
    <Sheet open locked onClose={onClose} className="cmp-sheet">
      <div className="compose-hub">
        <div className="compose-hub__bar">
          <div className="compose-hub__tabs" role="tablist" aria-label="Что опубликовать">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} className={cn('compose-hub__tab', tab === t.id && 'is-on')} onClick={() => setTab(t.id)}>
                {t.label}
              </button>
            ))}
          </div>
          <button type="button" className="compose-hub__x" onClick={onClose} aria-label="Закрыть">
            <X size={18} />
          </button>
        </div>
        {tab === 'post' && <PostComposer variant="sheet" autoFocus onCancel={onClose} onDone={onClose} />}
        {tab === 'video' && (
          <LaunchCard icon={<Film size={30} />} title="Новое видео" text="Выберите ролик, добавьте название, описание и ссылки. Обложка создастся по первому кадру." action="Загрузить видео" onClick={() => goto('/video/upload')} />
        )}
        {tab === 'reel' && (
          <LaunchCard icon={<Clapperboard size={30} />} title="Новый Reels" text="Вертикальное видео с описанием и ссылками на соцсети." action="Создать Reels" onClick={() => goto('/reels/new')} />
        )}
        {tab === 'story' && (
          <LaunchCard icon={<Clock3 size={30} />} title="Новая история" text="Фото или видео с подписью — исчезает через сутки." action="Добавить историю" onClick={() => goto('/stories/new')} />
        )}
      </div>
    </Sheet>
  );
}
