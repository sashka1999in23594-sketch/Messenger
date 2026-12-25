import { useEffect, useState } from 'react';
import type { MediaItem } from '@omni/shared';
import { openMedia } from './signal';

/** Вложения с готовыми к показу ссылками: зашифрованные расшифровываются здесь, остальные — как есть. */
export function useOpenMedia(media: MediaItem[]): MediaItem[] {
  const sealed = media.some((m) => m.seal);
  const key = media.map((m) => m.id).join();
  const [ready, setReady] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!sealed) return;
    let alive = true;
    for (const m of media) {
      if (!m.seal) continue;
      openMedia(m)
        .then((url) => alive && setReady((r) => ({ ...r, [m.id]: url })))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [key, sealed]); // eslint-disable-line react-hooks/exhaustive-deps
  return sealed ? media.map((m) => (m.seal ? { ...m, url: ready[m.id] ?? '' } : m)) : media;
}
