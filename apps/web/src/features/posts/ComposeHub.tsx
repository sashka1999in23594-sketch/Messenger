import { useRef, useState } from 'react';
import { Clapperboard, Clock3, FileText, Plus, SquarePlay, Type, X } from 'lucide-react';
import { confirm } from '../../shared/ui';
import { cn } from '../../shared/lib/format';
import { Sheet } from '../misc/kit';
import { DraftsPage } from '../social/drafts';
import { StoryComposer } from '../stories/StoryComposer';
import { UploadVideoForm } from '../video/upload';
import { PostComposer } from './PostComposer';
import './compose-hub.css';

type MediaTab = 'story' | 'reel' | 'video';
type Tab = 'post' | MediaTab | 'drafts' | 'scheduled';

const TABS = [
  { id: 'post', label: 'Пост', icon: Type },
  { id: 'story', label: 'История', icon: Plus },
  { id: 'reel', label: 'Reels', icon: Clapperboard },
  { id: 'video', label: 'Видео', icon: SquarePlay },
  { id: 'drafts', label: 'Черновики', icon: FileText },
  { id: 'scheduled', label: 'Премьера', icon: Clock3 },
] as const;

function isMediaTab(tab: Tab): tab is MediaTab {
  return tab === 'story' || tab === 'reel' || tab === 'video';
}

export function ComposeHub({ onClose, storyFiles }: { onClose: () => void; storyFiles?: File[] }) {
  const [tab, setTab] = useState<Tab>(storyFiles?.length ? 'story' : 'post');
  const [selection, setSelection] = useState<Partial<Record<MediaTab, File[]>>>(() =>
    storyFiles?.length ? { story: storyFiles } : {},
  );
  const [postDirty, setPostDirty] = useState(false);
  const storyPicker = useRef<HTMLInputElement>(null);
  const videoPicker = useRef<HTMLInputElement>(null);
  const reelPicker = useRef<HTMLInputElement>(null);
  const pickers = { story: storyPicker, video: videoPicker, reel: reelPicker };
  const choose = (next: Tab) => {
    if (isMediaTab(next) && !selection[next]) {
      pickers[next].current?.click();
    } else {
      setTab(next);
    }
  };
  const close = async () => {
    if ((postDirty || Object.keys(selection).length > 0) && !(await confirm({
      title: 'Закрыть редактор?',
      text: 'Несохранённые изменения будут потеряны.',
      confirmLabel: 'Закрыть',
      danger: true,
    }))) return;
    onClose();
  };
  const label = TABS.find(({ id }) => id === tab)?.label;

  return (
    <Sheet open locked onClose={onClose} className="publish-sheet" ariaLabel="Новая публикация">
      <div className="publish-hub">
        <header className="publish-hub__header">
          <span className="publish-hub__mark"><Plus size={18} /></span>
          <strong>Новая публикация</strong>
          <span className="publish-hub__section">— {label}</span>
          <button type="button" className="publish-hub__close" onClick={() => void close()} aria-label="Закрыть редактор">
            <X size={20} />
          </button>
        </header>
        <div className="publish-hub__body">
          <nav className="publish-hub__nav" aria-label="Публикации">
            <span className="publish-hub__label">Что публикуем</span>
            {TABS.map(({ id, label: title, icon: Icon }) => (
              <button key={id} type="button" className={cn('publish-hub__tab', tab === id && 'is-active')} aria-current={tab === id ? 'true' : undefined} onClick={() => choose(id)}>
                <Icon size={17} /> {title}
              </button>
            ))}
          </nav>
          <div className="publish-hub__content">
            <div hidden={tab !== 'post'}>
              <PostComposer variant="card" onDone={onClose} onDraftSaved={onClose} onDirtyChange={setPostDirty} />
            </div>
            {(['story', 'video', 'reel'] as const).map((kind) => (
              <input key={kind} ref={pickers[kind]} type="file" accept={kind === 'story' ? 'image/*,video/*' : 'video/*'} multiple={kind === 'story'} hidden onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []).filter((file) =>
                  kind === 'story' ? /^(image|video)\//.test(file.type) : file.type.startsWith('video/'),
                );
                event.currentTarget.value = '';
                if (files.length) {
                  setSelection((current) => ({ ...current, [kind]: files }));
                  setTab(kind);
                }
              }} />
            ))}
            {selection.story && <div hidden={tab !== 'story'}><StoryComposer files={selection.story} onDone={onClose} /></div>}
            {selection.video && <div hidden={tab !== 'video'}><UploadVideoForm kind="video" initialFile={selection.video[0]} onDone={onClose} /></div>}
            {selection.reel && <div hidden={tab !== 'reel'}><UploadVideoForm kind="short" initialFile={selection.reel[0]} onDone={onClose} /></div>}
            {(tab === 'drafts' || tab === 'scheduled') && <DraftsPage key={tab} filter={tab} embedded />}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
