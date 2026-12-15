/**
 * Браузер Sunnet: вкладки, адресная строка, поиск (Википедия и сам Sunnet), закладки,
 * история с поиском и очисткой, приватные вкладки (без истории), загрузки сразу в облако.
 * Сайты открываются внутри, если сами это разрешают; иначе — кнопка «Открыть отдельно».
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, ArrowRight, Bookmark, BookmarkCheck, CloudDownload, ExternalLink, EyeOff, History, Lock, MoreVertical, Plane, Plus, RotateCw, Search, Trash2, X } from 'lucide-react';
import { api, errorMessage } from '../../shared/api/client';
import { toast } from '../../shared/stores/ui';
import { useUploads } from '../../shared/stores/uploads';
import { createItem } from '../desktop/cloud';
import { isDesktopApp, openWeb } from '../apps/openWeb';
import { SunBurst } from '../../shared/ui/SunBurst';
import './browser.css';

interface Tab {
  id: string;
  url: string | null;
  query: string | null;
  back: string[];
  forward: string[];
  private: boolean;
}
interface Visit {
  url: string;
  title: string;
  at: number;
}

const read = <T,>(k: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? '') as T;
  } catch {
    return d;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* хранилище недоступно */
  }
};
const uid = () => Math.random().toString(36).slice(2, 9);
const newTab = (priv = false): Tab => ({ id: uid(), url: null, query: null, back: [], forward: [], private: priv });

/** Что ввели в адресную строку: адрес сайта или поисковый запрос. */
function resolve(input: string): { url?: string; query?: string } {
  const t = input.trim();
  if (/^https?:\/\//i.test(t)) return { url: t.replace(/^http:/i, 'https:') };
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) && !t.includes(' ')) return { url: `https://${t}` };
  return { query: t };
}

export function BrowserPage() {
  // /browser?q=… — поиск сразу (например, из адресной строки встроенного браузера)
  const [tabs, setTabs] = useState<Tab[]>(() => {
    const q = new URLSearchParams(window.location.search).get('q')?.trim();
    return [{ ...newTab(), query: q ? q.slice(0, 200) : null }];
  });
  const [activeId, setActiveId] = useState(tabs[0]!.id);
  const [bookmarks, setBookmarks] = useState<Visit[]>(() => read('sunnet-browser-bookmarks', []));
  const [history, setHistory] = useState<Visit[]>(() => read('sunnet-browser-history', []));
  const [panel, setPanel] = useState<'none' | 'history' | 'bookmarks' | 'downloads'>('none');
  const uploads = useUploads((state) => state.jobs);
  const [downloads, setDownloads] = useState<{ id: string; name: string; state: 'loading' | 'done' | 'error'; text?: string }[]>([]);
  const [queries, setQueries] = useState<string[]>(() => read('sunnet-browser-queries', []));
  const [menu, setMenu] = useState(false);
  const [sugOpen, setSugOpen] = useState(false);
  const tab = tabs.find((t) => t.id === activeId) ?? tabs[0]!;
  const [address, setAddress] = useState('');
  useEffect(() => setAddress(tab.url ?? tab.query ?? ''), [tab.id, tab.url, tab.query]);

  // Подсказки адресной строки: недавние запросы, история и закладки по вводу
  const suggestions = useMemo(() => {
    const q = address.trim().toLowerCase();
    if (!q || q === (tab.url ?? '').toLowerCase() || q === (tab.query ?? '').toLowerCase()) return [];
    const seen = new Set<string>();
    const out: { kind: 'query' | 'site'; text: string; sub?: string }[] = [];
    for (const x of queries) if (x.toLowerCase().includes(q) && !seen.has(x)) (seen.add(x), out.push({ kind: 'query', text: x }));
    for (const v of [...history, ...bookmarks]) if (!seen.has(v.url) && (v.url.toLowerCase().includes(q) || v.title.toLowerCase().includes(q))) (seen.add(v.url), out.push({ kind: 'site', text: v.url, sub: v.title }));
    return out.slice(0, 7);
  }, [address, queries, history, bookmarks, tab.url, tab.query]);

  const patch = (id: string, f: (t: Tab) => Tab) => setTabs((ts) => ts.map((t) => (t.id === id ? f(t) : t)));
  const rememberQuery = (q: string) => {
    if (tab.private) return;
    const next = [q, ...queries.filter((x) => x !== q)].slice(0, 50);
    setQueries(next);
    write('sunnet-browser-queries', next);
  };
  const clearHistory = (span: 'hour' | 'today' | 'all') => {
    let cut = 0;
    if (span === 'hour') cut = Date.now() - 3_600_000;
    else if (span === 'today') {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      cut = d.getTime();
    }
    const next = span === 'all' ? [] : history.filter((v) => v.at < cut);
    setHistory(next);
    write('sunnet-browser-history', next);
    if (span === 'all') {
      setQueries([]);
      write('sunnet-browser-queries', []);
    }
  };
  const go = (input: string) => {
    const r = resolve(input);
    if (!r.url && !r.query) return;
    setSugOpen(false);
    if (r.query) rememberQuery(r.query.trim());
    // В приложении для компьютера сайт открывается во встроенном браузере Sunnet —
    // там работают все сайты, вход, видео, а скачанное уходит в облако
    if (r.url && isDesktopApp()) {
      openWeb(r.url);
      if (!tab.private) {
        const h = [{ url: r.url, title: new URL(r.url).hostname, at: Date.now() }, ...history.filter((v) => v.url !== r.url)].slice(0, 300);
        setHistory(h);
        write('sunnet-browser-history', h);
      }
      return;
    }
    patch(tab.id, (t) => ({ ...t, back: [...t.back, t.url ?? (t.query ? `?${t.query}` : '')].filter(Boolean), forward: [], url: r.url ?? null, query: r.query ?? null }));
    if (r.url && !tab.private) {
      const h = [{ url: r.url, title: new URL(r.url).hostname, at: Date.now() }, ...history.filter((v) => v.url !== r.url)].slice(0, 300);
      setHistory(h);
      write('sunnet-browser-history', h);
    }
  };
  const step = (dir: 'back' | 'forward') =>
    patch(tab.id, (t) => {
      const list = dir === 'back' ? t.back : t.forward;
      if (!list.length) return t;
      const target = list[list.length - 1]!;
      const cur = t.url ?? (t.query ? `?${t.query}` : '');
      const rest = list.slice(0, -1);
      const isQ = target.startsWith('?');
      return { ...t, url: isQ ? null : target, query: isQ ? target.slice(1) : null, back: dir === 'back' ? rest : [...t.back, cur], forward: dir === 'forward' ? rest : [...t.forward, cur] };
    });
  const marked = !!tab.url && bookmarks.some((b) => b.url === tab.url);
  const toggleMark = () => {
    if (!tab.url) return;
    const next = marked ? bookmarks.filter((b) => b.url !== tab.url) : [{ url: tab.url, title: new URL(tab.url).hostname, at: Date.now() }, ...bookmarks];
    setBookmarks(next);
    write('sunnet-browser-bookmarks', next);
  };
  const download = async (url: string) => {
    const id = uid();
    const name = new URL(url).pathname.split('/').pop() || 'файл';
    setDownloads((d) => [{ id, name: name.slice(0, 80), state: 'loading' }, ...d]);
    setPanel('downloads');
    try {
      const r = await api.post<{ media: { id: string }; name: string }>('/browser/download', { url });
      const item = await createItem({ kind: 'file', name: r.name, mediaId: r.media.id });
      if (!item) throw new Error('Не удалось сохранить файл на рабочий стол');
      setDownloads((d) => d.map((x) => (x.id === id ? { ...x, state: 'done', text: 'Проверено и сохранено на рабочий стол' } : x)));
      toast({ text: `«${r.name}» — на рабочем столе`, kind: 'success' });
    } catch (e) {
      setDownloads((d) => d.map((x) => (x.id === id ? { ...x, state: 'error', text: errorMessage(e) } : x)));
    }
  };

  return (
    <div className="brw">
      <div className="brw__tabs" role="tablist" aria-label="Вкладки">
        {tabs.map((t) => (
          <div key={t.id} className={`brw__tab${t.id === tab.id ? ' is-on' : ''}${t.private ? ' is-private' : ''}`}>
            <button type="button" role="tab" aria-selected={t.id === tab.id} onClick={() => setActiveId(t.id)}>
              {t.private && <EyeOff size={13} />}
              <span>{t.url ? new URL(t.url).hostname : t.query ? t.query : 'Новая вкладка'}</span>
            </button>
            <button
              type="button"
              className="brw__close"
              aria-label="Закрыть вкладку"
              onClick={() => {
                // Последнюю вкладку тоже можно закрыть — браузер при этом не закрывается,
                // а открывается чистая новая вкладка (как в Chrome/Яндекс.Браузере).
                if (tabs.length === 1) {
                  const fresh = newTab();
                  setTabs([fresh]);
                  setActiveId(fresh.id);
                  return;
                }
                const rest = tabs.filter((x) => x.id !== t.id);
                setTabs(rest);
                if (t.id === tab.id) setActiveId(rest[rest.length - 1]!.id);
              }}
            >
              <X size={13} />
            </button>
          </div>
        ))}
        <button type="button" className="brw__new" aria-label="Новая вкладка" onClick={() => (setTabs((ts) => [...ts, newTab()]), setActiveId(''))}>
          <Plus size={16} />
        </button>
        <button type="button" className="brw__new" aria-label="Приватная вкладка" title="Приватная вкладка — без истории" onClick={() => {
          const t = newTab(true);
          setTabs((ts) => [...ts, t]);
          setActiveId(t.id);
        }}>
          <EyeOff size={15} />
        </button>
      </div>
      <form
        className="brw__bar"
        onSubmit={(e) => {
          e.preventDefault();
          go(address);
        }}
      >
        <button type="button" aria-label="Назад" disabled={!tab.back.length} onClick={() => step('back')}>
          <ArrowLeft size={17} />
        </button>
        <button type="button" aria-label="Вперёд" disabled={!tab.forward.length} onClick={() => step('forward')}>
          <ArrowRight size={17} />
        </button>
        <button type="button" aria-label="Обновить" onClick={() => tab.url && patch(tab.id, (t) => ({ ...t, url: `${t.url!.split('#')[0]}#${uid()}` }))}>
          <RotateCw size={16} />
        </button>
        <label className="brw__address">
          {tab.url ? <Lock size={14} className="brw__lock" /> : <Search size={14} />}
          <input
            value={address}
            onChange={(e) => (setAddress(e.target.value), setSugOpen(true))}
            onFocus={() => setSugOpen(true)}
            onBlur={() => setTimeout(() => setSugOpen(false), 120)}
            placeholder="Введите запрос или адрес сайта"
            aria-label="Адрес или запрос"
            spellCheck={false}
          />
          {sugOpen && suggestions.length > 0 && (
            <ul className="brw__suggest" role="listbox">
              {suggestions.map((s) => (
                <li key={s.kind + s.text}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(s.text)}>
                    {s.kind === 'query' ? <History size={14} /> : <Search size={14} />}
                    <span className="brw__suggest-text">{s.kind === 'query' ? s.text : (s.sub ?? s.text)}</span>
                    {s.kind === 'site' && <span className="brw__suggest-url">{s.text.replace(/^https:\/\//, '')}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </label>
        <button type="button" aria-label={marked ? 'Убрать из закладок' : 'В закладки'} disabled={!tab.url} onClick={toggleMark} className={marked ? 'is-on' : ''}>
          {marked ? <BookmarkCheck size={17} /> : <Bookmark size={17} />}
        </button>
        <button type="button" aria-label="Скачать на рабочий стол" title="Скачать файл по этой ссылке на рабочий стол" disabled={!tab.url} onClick={() => tab.url && void download(tab.url)}>
          <CloudDownload size={17} />
        </button>
        <div className="brw__more">
          <button type="button" aria-label="Меню браузера" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} className={menu ? 'is-on' : ''}>
            <MoreVertical size={17} />
          </button>
          {menu && (
            <>
              <div className="brw__menu-scrim" onClick={() => setMenu(false)} aria-hidden />
              <div className="brw__menu" role="menu">
                <button type="button" role="menuitem" onClick={() => (setPanel('history'), setMenu(false))}>
                  <History size={16} /> История
                </button>
                <button type="button" role="menuitem" onClick={() => (setPanel('bookmarks'), setMenu(false))}>
                  <Bookmark size={16} /> Закладки
                </button>
                <button type="button" role="menuitem" onClick={() => (setPanel('downloads'), setMenu(false))}>
                  <CloudDownload size={16} /> Загрузки
                </button>
                <div className="brw__menu-sep" aria-hidden />
                <span className="brw__menu-head">Очистить историю</span>
                <button type="button" role="menuitem" onClick={() => (clearHistory('hour'), setMenu(false))}>
                  <Trash2 size={16} /> За последний час
                </button>
                <button type="button" role="menuitem" onClick={() => (clearHistory('today'), setMenu(false))}>
                  <Trash2 size={16} /> За сегодня
                </button>
                <button type="button" role="menuitem" onClick={() => (clearHistory('all'), setMenu(false))}>
                  <Trash2 size={16} /> За всё время
                </button>
              </div>
            </>
          )}
        </div>
      </form>

      <div className="brw__body">
        {tab.url ? (
          <Site url={tab.url} />
        ) : tab.query ? (
          <Results q={tab.query} onOpen={go} onDownload={(u) => void download(u)} />
        ) : (
          <Home onSearch={go} priv={tab.private} bookmarks={bookmarks} onOpen={go} />
        )}
        {panel !== 'none' && (
          <aside className="brw__panel">
            <header>
              <b>{{ history: 'История', bookmarks: 'Закладки', downloads: 'Загрузки' }[panel]}</b>
              {panel === 'history' && history.length > 0 && (
                <button type="button" onClick={() => clearHistory('all')}>
                  <Trash2 size={14} /> Очистить
                </button>
              )}
              <button type="button" aria-label="Закрыть" onClick={() => setPanel('none')}>
                <X size={15} />
              </button>
            </header>
            {panel === 'downloads' ? (
              <ul>
                {uploads.map((upload) => (
                  <li key={`upload-${upload.id}`} className="brw__dl">
                    <b>{upload.name}</b>
                    {upload.state === 'error' ? <span>Ошибка загрузки</span> : (
                      <><progress max={1} value={upload.progress} aria-label="Загрузка в облако" /><span>{Math.round(upload.progress * 100)}%</span></>
                    )}
                  </li>
                ))}
                {downloads.map((d) => (
                  <li key={d.id} className={`brw__dl brw__dl--${d.state}`}>
                    <b>{d.name}</b>
                    <span>{d.state === 'loading' ? 'Скачиваем и проверяем…' : d.text}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <VisitList items={panel === 'history' ? history : bookmarks} onOpen={(u) => (go(u), setPanel('none'))} searchable={panel === 'history'} />
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function VisitList({ items, onOpen, searchable }: { items: Visit[]; onOpen: (u: string) => void; searchable: boolean }) {
  const [f, setF] = useState('');
  const list = useMemo(() => items.filter((v) => !f || v.url.toLowerCase().includes(f.toLowerCase())), [items, f]);
  return (
    <>
      {searchable && <input className="brw__find" value={f} onChange={(e) => setF(e.target.value)} placeholder="Поиск по истории" aria-label="Поиск по истории" />}
      {list.length === 0 && <p className="brw__muted">Пусто</p>}
      <ul>
        {list.map((v) => (
          <li key={v.url + v.at}>
            <button type="button" onClick={() => onOpen(v.url)}>
              <b>{v.title}</b>
              <span>{v.url}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Home({ onSearch, priv }: { onSearch: (q: string) => void; priv: boolean; bookmarks?: Visit[]; onOpen?: (u: string) => void }) {
  const [q, setQ] = useState('');
  return (
    <div className="brw-home">
      {/* Вместо надписи — живое солнце: лучи вращаются, вокруг плывут орбиты и искры */}
      <div className="brw-home__hero" aria-hidden>
        <span className="brw-home__orbit brw-home__orbit--a" />
        <span className="brw-home__orbit brw-home__orbit--b" />
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i} className="brw-home__spark" style={{ '--k': i } as React.CSSProperties} />
        ))}
        <SunBurst size={118} spin />
      </div>
      {priv && (
        <p className="brw-home__private">
          <EyeOff size={15} /> Приватная вкладка: история и поисковые запросы не сохраняются
        </p>
      )}
      <form
        className="brw-home__form"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) onSearch(q);
        }}
      >
        <label className="brw-home__box">
          <Search size={19} />
          <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Поиск или адрес сайта" placeholder="Найдите что угодно или введите адрес сайта" autoFocus />
          <button type="submit" className="brw-home__go" aria-label="Искать" disabled={!q.trim()}>
            <ArrowRight size={19} />
          </button>
        </label>
      </form>
    </div>
  );
}

function Results({ q, onOpen, onDownload }: { q: string; onOpen: (u: string) => void; onDownload: (u: string) => void }) {
  const [kind, setKind] = useState<'all' | 'images' | 'videos'>('all');
  const r = useQuery({
    queryKey: ['browser-search', q, kind],
    queryFn: () =>
      api.get<{ web: { title: string; url: string; snippet: string; source: string }[]; sunnet: { users: { username: string; displayName: string }[]; spaces: { id: string; name: string }[]; posts: { id: string; text: string; author: string }[] } }>(
        `/browser/search?q=${encodeURIComponent(q)}&kind=${kind}`,
      ),
  });
  return (
    <div className="brw-res">
      <nav className="brw-res__filters" aria-label="Тип результата">
        {([['all', 'Всё'], ['images', 'Картинки'], ['videos', 'Видео']] as const).map(([id, title]) => (
          <button key={id} type="button" className="chip" aria-pressed={kind === id} onClick={() => setKind(id)}>{title}</button>
        ))}
      </nav>
      {r.isLoading && <p className="brw__muted">Ищем…</p>}
      {r.isError && <p className="brw__muted">{errorMessage(r.error)}</p>}
      {r.data && (
        <>
          {kind === 'all' && (r.data.sunnet.users.length > 0 || r.data.sunnet.spaces.length > 0) && (
            <section className="brw-res__sunnet">
              <h3>В Sunnet</h3>
              {r.data.sunnet.users.map((u) => (
                <Link key={u.username} to={`/u/${u.username}`}>
                  {u.displayName} <span>@{u.username}</span>
                </Link>
              ))}
              {r.data.sunnet.spaces.map((s) => (
                <Link key={s.id} to={`/communities/${s.id}`}>
                  {s.name} <span>сообщество</span>
                </Link>
              ))}
            </section>
          )}
          {r.data.web.length === 0 && <p className="brw__muted">В интернете ничего не нашлось. Попробуйте другие слова.</p>}
          {r.data.web.map((w, i) => (
            <article key={w.url} className="brw-hit" style={{ '--i': i } as React.CSSProperties}>
              <span className="brw-hit__url">
                {w.source} · {w.url.replace(/^https:\/\//, '')}
              </span>
              <button type="button" className="brw-hit__title" onClick={() => onOpen(w.url)}>
                {w.title}
              </button>
              <p>{w.snippet}</p>
              <span className="brw-hit__acts">
                <a href={w.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink size={13} /> Открыть отдельно
                </a>
                {/\.(pdf|zip|png|jpe?g|webp|gif|mp4|mp3|webm)$/i.test(w.url) && (
                  <button type="button" onClick={() => onDownload(w.url)}>
                    <CloudDownload size={13} /> В облако
                  </button>
                )}
              </span>
            </article>
          ))}
        </>
      )}
    </div>
  );
}

/** Сайт внутри: в изоляции (sandbox). Многие сайты запрещают показ внутри — тогда открываем отдельно. */
function Site({ url }: { url: string }) {
  const [loading, setLoading] = useState(true);
  useEffect(() => setLoading(true), [url]);
  return (
    <div className="brw-site">
      {loading && (
        <div className="brw-fly" role="status" aria-label="Загружаем страницу">
          <span className="brw-fly__trail" aria-hidden />
          <Plane className="brw-fly__plane" size={18} aria-hidden />
        </div>
      )}
      <iframe src={url} title={url} onLoad={() => setLoading(false)} sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="strict-origin-when-cross-origin" />
      <div className="brw-site__hint">
        Страница пустая? Сайт запрещает показ внутри других приложений.{' '}
        <a href={url} target="_blank" rel="noopener noreferrer">
          Открыть отдельно <ExternalLink size={12} />
        </a>
      </div>
    </div>
  );
}
