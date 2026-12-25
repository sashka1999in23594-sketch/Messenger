import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import type { ChatSummary } from '@omni/shared';
import { api } from '../../shared/api/client';
import { Loading } from '../../shared/ui';
import { cn } from '../../shared/lib/format';
import { useBareLayout } from '../../app/layout/Shell';
import { usePrefs } from '../../shared/stores/prefs';
import { ChatInfo } from './ChatInfo';
import { CHANNEL_FOLDERS, ChatList } from './ChatList';
import { ChatView } from './ChatView';
import { useMe } from '../../shared/stores/session';
import { DetailHead } from './DetailHead';
export { DetailHead };
import { useChatUi } from './store';
import { ChatWallpaper } from './wallpapers';
import './chats.css';

const recentKey = (userId: string, variant: 'chats' | 'channels') => `sunnet.recent.${userId}.${variant}`;


export function ChatsLayout({ variant = 'chats' }: { variant?: 'chats' | 'channels' }) {
  const { chatId, folder: routeFolder } = useParams();
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const me = useMe();
  const channels = variant === 'channels';
  const host = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  const [remembered, setRemembered] = useState<{ key: string; id: string | null } | null>(null);
  const storageKey = recentKey(me.id, variant);
  const recent = remembered?.key === storageKey ? remembered.id : null;
  const infoOpen = useChatUi((s) => s.infoOpen);
  const setInfo = useChatUi((s) => s.setInfo);
  const msgScale = usePrefs((s) => s.messageScale ?? 100);
  const channelFolder = CHANNEL_FOLDERS.find((item) => item.path === pathname)?.id;
  const folder = channels ? channelFolder ?? state?.folder ?? 'channels' : routeFolder ?? state?.folder ?? 'all';
  const hasDetail = !!chatId || /^\/chats\/(new|saved|x)\b/.test(pathname) || pathname === '/channels/new';
  const atRoot = pathname === `/${variant}`;
  const resumeId = wide && atRoot && !chatId ? recent : null;
  const detailId = chatId ?? resumeId;
  useBareLayout(true);

  useEffect(() => {
    setRemembered({ key: storageKey, id: localStorage.getItem(storageKey) });
  }, [storageKey]);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWide((entry?.contentRect.width ?? 0) >= 700));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setInfo(false);
  }, [detailId, setInfo]);

  const record = useCallback((id: string) => {
    localStorage.setItem(storageKey, id);
    setRemembered((previous) => previous?.key === storageKey && previous.id === id ? previous : { key: storageKey, id });
  }, [storageKey]);
  const forget = useCallback((id: string) => {
    if (localStorage.getItem(storageKey) === id) localStorage.removeItem(storageKey);
    setRemembered((previous) => previous?.key === storageKey && previous.id === id ? null : previous);
  }, [storageKey]);

  return (
    <div className="chats-host" ref={host}>
      <div className={cn('chats', hasDetail && 'chats--detail', infoOpen && detailId && 'chats--info')} style={{ '--msg-scale': msgScale / 100 } as React.CSSProperties}>
        <ChatList folder={folder} variant={variant} activeId={detailId} onFolder={(f) => {
          const target = channels ? CHANNEL_FOLDERS.find((item) => item.id === f)?.path : f === 'all' ? '/chats' : `/chats/folder/${f}`;
          if (target) navigate(target);
        }} />
        <section className="chats__detail">
          {detailId && <ChatWallpaper chatId={detailId} plain={channels} />}
          {detailId ? <ChatView key={detailId} chatIdOverride={detailId} onOpened={record} onForgotten={forget} /> : <Outlet />}
        </section>
        {infoOpen && detailId && <ChatInfo chatId={detailId} onClose={() => setInfo(false)} />}
      </div>
    </div>
  );
}

export function NoChannelSelected() {
  return null;
}

export function NoChatSelected() {
  return null;
}

/** «Избранное»: создаётся при первом открытии и сразу открывается. */
export function OpenSaved() {
  const q = useQuery({
    queryKey: ['saved-chat'],
    queryFn: () => api.post<ChatSummary>('/chats/saved'),
  });
  if (q.data) return <Navigate to={`/chats/${q.data.id}`} replace />;
  return <Loading />;
}
