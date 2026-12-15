import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Pencil, Plus, X } from 'lucide-react';
import { LIMITS, STORY_BATCH_LIMIT, type MediaItem, type Story, type StoryDraft } from '@omni/shared';
import { api, errorMessage } from '../../shared/api/client';
import { queryClient } from '../../shared/api/query';
import { cn } from '../../shared/lib/format';
import { uploadAny } from '../../shared/lib/media';
import { useMe } from '../../shared/stores/session';
import { toast } from '../../shared/stores/ui';
import { Button, Switch } from '../../shared/ui';
import { refreshStories } from './api';
import './stories.css';

interface Slide {
  id: number;
  file?: File;
  media?: MediaItem;
  caption: string;
}

function Preview({ file }: { file: File }) {
  const [source, setSource] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return file.type.startsWith('video/')
    ? <video src={source || undefined} muted playsInline preload="metadata" />
    : <img src={source || undefined} alt="" />;
}

export function StoryComposer({ files = [], draft, onDone }: { files?: File[]; draft?: StoryDraft; onDone: () => void }) {
  const me = useMe();
  const [slides, setSlides] = useState<Slide[]>(() =>
    draft ? draft.items.map(({ media, text }, id) => ({ id, media, caption: text }))
      : files.slice(0, STORY_BATCH_LIMIT).map((file, id) => ({ id, file, caption: '' })),
  );
  const nextId = useRef(slides.length);
  const picker = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [audience, setAudience] = useState<'all' | 'close'>(draft?.audience ?? 'all');
  const [allowReplies, setAllowReplies] = useState(draft?.allowReplies ?? true);
  const [progress, setProgress] = useState(0);
  const uploaded = useRef(new Map<File, string>());
  const controller = useRef<AbortController | null>(null);
  const selected = slides.find((slide) => slide.id === editing);

  useEffect(() => () => controller.current?.abort(), []);

  const publish = useMutation({
    mutationFn: async (action: 'publish' | 'draft') => {
      const abort = new AbortController();
      controller.current = abort;
      const items = [];
      for (const [index, slide] of slides.entries()) {
        let mediaId = slide.media?.id ?? (slide.file && uploaded.current.get(slide.file));
        if (!mediaId && slide.file) {
          const media = await uploadAny(slide.file, {
            signal: abort.signal,
            onProgress: (value) => setProgress((index + value) / slides.length),
          });
          mediaId = media.id;
          uploaded.current.set(slide.file, mediaId);
        }
        if (!mediaId) throw new Error('Файл истории недоступен');
        items.push({ mediaId, text: slide.caption.trim(), audience, allowReplies });
        setProgress((index + 1) / slides.length);
      }
      abort.signal.throwIfAborted();
      if (action === 'draft') {
        return draft ? api.put(`/me/story-drafts/${draft.id}`, { items }) : api.post('/me/story-drafts', { items });
      }
      return api.post<{ items: Story[] }>(draft ? `/me/story-drafts/${draft.id}/publish` : '/stories/batch', { items });
    },
    onSuccess: (_result, action) => {
      void queryClient.invalidateQueries({ queryKey: ['story-drafts'] });
      if (action === 'publish') refreshStories(me.id);
      const text = action === 'draft' ? 'Черновик истории сохранён' : slides.length === 1 ? 'История опубликована' : 'Истории опубликованы';
      toast({ text, kind: 'success' });
      onDone();
    },
    onError: (error) => {
      if (!controller.current?.signal.aborted) toast({ text: errorMessage(error), kind: 'error' });
    },
  });

  return (
    <div className="story-composer">
      <fieldset disabled={publish.isPending}>
        <div className="story-composer__frames">
          {slides.map((slide, index) => (
            <div key={slide.id} className={cn('story-composer__frame', editing === slide.id && 'is-editing')}>
              {slide.file ? <Preview file={slide.file} /> : slide.media?.kind === 'video'
                ? <video src={slide.media.url} muted playsInline preload="metadata" />
                : <img src={slide.media?.url} alt="" />}
              {slide.caption && <span className="story-composer__caption">{slide.caption}</span>}
              <div className="story-composer__actions">
                <button type="button" title="Изменить подпись" aria-label={`Изменить подпись к кадру ${index + 1}`} onClick={() => setEditing(slide.id)}>
                  <Pencil size={15} />
                </button>
                <button type="button" title="Убрать кадр" aria-label={`Убрать кадр ${index + 1}`} onClick={() => {
                  if (slide.file) uploaded.current.delete(slide.file);
                  setSlides((current) => current.filter(({ id }) => id !== slide.id));
                }}>
                  <X size={15} />
                </button>
              </div>
            </div>
          ))}
          {slides.length < STORY_BATCH_LIMIT && (
            <button type="button" className="story-composer__add" onClick={() => picker.current?.click()}>
              <Plus size={22} /> Добавить
            </button>
          )}
        </div>
        <input ref={picker} type="file" accept="image/*,video/*" multiple hidden onChange={(event) => {
          const additions = Array.from(event.currentTarget.files ?? [])
            .filter((file) => /^(image|video)\//.test(file.type))
            .slice(0, STORY_BATCH_LIMIT - slides.length)
            .map((file) => ({ id: nextId.current++, file, caption: '' }));
          setSlides((current) => [...current, ...additions]);
          event.currentTarget.value = '';
        }} />
        {selected && (
          <label className="story-composer__field" key={selected.id}>
            Подпись к кадру
            <input autoFocus value={selected.caption} maxLength={LIMITS.storyTextMax} onChange={(event) => {
              const caption = event.target.value;
              setSlides((current) => current.map((slide) => slide.id === selected.id ? { ...slide, caption } : slide));
            }} />
          </label>
        )}
        <div className="story-composer__options">
          <label>Аудитория
            <select value={audience} onChange={(event) => setAudience(event.target.value === 'close' ? 'close' : 'all')}>
              <option value="all">Подписчики</option>
              <option value="close">Близкие друзья</option>
            </select>
          </label>
          <label>Ответы <Switch checked={allowReplies} onChange={setAllowReplies} label="Разрешить ответы" /></label>
        </div>
      </fieldset>
      {publish.isPending && <progress max={1} value={progress} aria-label="Загрузка истории" />}
      <div className="story-composer__footer">
        <Button variant="secondary" disabled={!slides.length || publish.isPending} onClick={() => publish.mutate('draft')}>В черновики</Button>
        <Button loading={publish.isPending} disabled={!slides.length} onClick={() => publish.mutate('publish')}>Опубликовать</Button>
      </div>
    </div>
  );
}
