/**
 * Действия с публикациями с оптимистичным обновлением: лайк/закладка
 * мгновенно отражаются во ВСЕХ местах, где пост закэширован (лента, профиль,
 * страница поста, поиск…), а при ошибке — откатываются.
 */
import { useMutation } from '@tanstack/react-query';
import type { Post } from '@omni/shared';
import { api, errorMessage } from '../../shared/api/client';
import { queryClient } from '../../shared/api/query';
import { toast } from '../../shared/stores/ui';

function isPost(v: unknown): v is Post {
  return !!v && typeof v === 'object' && 'stats' in v && 'kind' in v && 'author' in v && 'viewer' in v;
}

function deepPatch(value: unknown, id: string, patch: (p: Post) => Post): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((v) => {
      const n = deepPatch(v, id, patch);
      if (n !== v) changed = true;
      return n;
    });
    return changed ? next : value;
  }
  if (!value || typeof value !== 'object') return value;
  if (isPost(value)) {
    let p = value;
    if (p.id === id) p = patch(p);
    if (p.repostOf) {
      const inner = deepPatch(p.repostOf, id, patch) as Post;
      if (inner !== p.repostOf) p = { ...p, repostOf: inner };
    }
    return p;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const n = deepPatch(v, id, patch);
    if (n !== v) changed = true;
    out[k] = n;
  }
  return changed ? out : value;
}

export function patchPostEverywhere(id: string, patch: (p: Post) => Post): void {
  for (const q of queryClient.getQueryCache().getAll()) {
    const data = q.state.data;
    if (!data) continue;
    const next = deepPatch(data, id, patch);
    if (next !== data) queryClient.setQueryData(q.queryKey, next);
  }
}

/** Убрать публикацию из кэша; keyFilter — только из этих списков (например, «Закладки») */
export function removePostEverywhere(id: string, keyFilter?: (key: readonly unknown[]) => boolean): void {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const filtered = value.filter((v) => !(isPost(v) && v.id === id) && !(v && typeof v === 'object' && 'post' in v && isPost((v as { post: unknown }).post) && (v as { post: Post }).post.id === id));
      const mapped = filtered.map(strip);
      return mapped.length !== value.length || mapped.some((v, i) => v !== filtered[i]) ? mapped : value;
    }
    if (!value || typeof value !== 'object' || isPost(value)) return value;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const n = strip(v);
      if (n !== v) changed = true;
      out[k] = n;
    }
    return changed ? out : value;
  };
  for (const q of queryClient.getQueryCache().getAll()) {
    const data = q.state.data;
    if (!data || (keyFilter && !keyFilter(q.queryKey))) continue;
    const next = strip(data);
    if (next !== data) queryClient.setQueryData(q.queryKey, next);
  }
}

/** Списки, из которых публикация должна пропасть сразу после снятия отметки */
const LISTS: Record<'liked' | 'bookmarked' | 'watchLater', (key: readonly unknown[]) => boolean> = {
  liked: (k) => (k[0] === 'saved-posts' && k[1] === 'liked') || (k[0] === 'library' && k[1] === 'liked'),
  bookmarked: (k) => (k[0] === 'saved-posts' && k[1] === 'bookmarks') || (k[0] === 'collections' && k[1] === 'posts'),
  watchLater: (k) => k[0] === 'library' && k[1] === 'watch-later',
};

/**
 * Лайк и дизлайк — взаимоисключающие реакции: включая одну, гасим другую
 * (и в отметке, и в счётчике). Истину подтверждает ответ сервера.
 */
function useReaction(post: Post, kind: 'like' | 'dislike') {
  const mine = kind === 'like' ? 'liked' : 'disliked';
  const other = kind === 'like' ? 'disliked' : 'liked';
  const myStat = kind === 'like' ? 'likes' : 'dislikes';
  const otherStat = kind === 'like' ? 'dislikes' : 'likes';
  const apply = (on: boolean) =>
    patchPostEverywhere(post.id, (p) => {
      const clearsOther = on && p.viewer[other];
      return {
        ...p,
        viewer: { ...p.viewer, [mine]: on, ...(clearsOther ? { [other]: false } : {}) },
        stats: {
          ...p.stats,
          [myStat]: Math.max(0, p.stats[myStat] + (on ? 1 : -1)),
          ...(clearsOther ? { [otherStat]: Math.max(0, p.stats[otherStat] - 1) } : {}),
        },
      };
    });
  return useMutation({
    mutationFn: (on: boolean) => (on ? api.post(`/posts/${post.id}/${kind}`) : api.del(`/posts/${post.id}/${kind}`)),
    onMutate: (on: boolean) => apply(on),
    onSuccess: (data, on) => {
      // Ответ сервера — точное состояние реакций и счётчиков.
      if (isPost(data)) patchPostEverywhere(post.id, () => data);
      if (kind === 'like' && !on) removePostEverywhere(post.id, LISTS.liked);
    },
    onError: (e, on) => {
      apply(!on);
      toast({ text: errorMessage(e), kind: 'error' });
    },
  });
}

function useToggle(post: Post, field: 'bookmarked' | 'watchLater', path: string, statKey?: 'likes') {
  const apply = (on: boolean) =>
    patchPostEverywhere(post.id, (p) => ({
      ...p,
      viewer: { ...p.viewer, [field]: on },
      stats: statKey ? { ...p.stats, [statKey]: Math.max(0, p.stats[statKey] + (on ? 1 : -1)) } : p.stats,
    }));
  return useMutation({
    mutationFn: (on: boolean) => (on ? api.post(`/posts/${post.id}/${path}`) : api.del(`/posts/${post.id}/${path}`)),
    onMutate: (on: boolean) => apply(on),
    onSuccess: (_d, on) => {
      if (!on) removePostEverywhere(post.id, LISTS[field]);
      // Коллекции считают сохранённое — обновим счётчики
      if (field === 'bookmarked') void queryClient.invalidateQueries({ queryKey: ['collections'], refetchType: 'active' });
    },
    onError: (e, on) => {
      apply(!on);
      toast({ text: errorMessage(e), kind: 'error' });
    },
  });
}

export function usePostActions(post: Post) {
  const like = useReaction(post, 'like');
  const dislike = useReaction(post, 'dislike');
  const bookmark = useToggle(post, 'bookmarked', 'bookmark');
  const watchLater = useToggle(post, 'watchLater', 'watch-later');

  const repost = useMutation({
    mutationFn: (input: boolean | { on: boolean; followers: boolean }) => {
      const on = typeof input === 'boolean' ? input : input.on;
      return on ? api.post(`/posts/${post.id}/repost`, { followers: typeof input !== 'boolean' && input.followers }) : api.del(`/posts/${post.id}/repost`);
    },
    onSuccess: (_data, input) => {
      const on = typeof input === 'boolean' ? input : input.on;
      patchPostEverywhere(post.id, (current) => ({
        ...current,
        viewer: { ...current.viewer, reposted: on },
        stats: { ...current.stats, reposts: Math.max(0, current.stats.reposts + (on ? 1 : -1)) },
      }));
      toast(on ? 'Репост опубликован' : 'Репост удалён');
      void queryClient.invalidateQueries({ queryKey: ['feed'] });
    },
    onError: (e) => toast({ text: errorMessage(e), kind: 'error' }),
  });

  const remove = useMutation({
    mutationFn: () => api.del(`/posts/${post.id}`),
    onSuccess: () => {
      removePostEverywhere(post.id);
      void queryClient.invalidateQueries({ queryKey: ['reels-overview'] });
      toast('Публикация удалена');
    },
    onError: (e) => toast({ text: errorMessage(e), kind: 'error' }),
  });

  return { like, dislike, bookmark, watchLater, repost, remove };
}

export function shareLink(path: string): void {
  const url = `${location.origin}${path}`;
  if (navigator.share) {
    navigator.share({ url }).catch(() => undefined);
    return;
  }
  void navigator.clipboard.writeText(url).then(() => toast('Ссылка скопирована'));
}
