/**
 * Каталог приложений — кнопка «+» в доке. Поиск, категории, подборки.
 * Честно про способ подключения: у большинства сервисов нет API для встраивания
 * чужого аккаунта, поэтому они открываются официальной веб-версией в отдельном окне
 * браузера. Объединение чатов Telegram/WhatsApp — отдельная серверная интеграция
 * (Telegram — TDLib на сервере, WhatsApp — только Business Cloud API), она в работе.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router';
import { BookOpen, Briefcase, Code2, ExternalLink, Film, Gamepad2, Link2, MessageCircle, MonitorDown, Music, Search, Sparkles, Users, Wrench } from 'lucide-react';
import { openPath } from '../desktop/fx';
import { installHistory, openInstaller } from './Installer';
import { toast } from '../../shared/stores/ui';
import { openWeb } from './openWeb';
import { Verified } from '../../shared/ui/Avatar';
import { CATALOG, CATEGORIES, type CatalogApp } from './catalog';
import './apps.css';

const KEY = 'sunnet-apps-opened';

/** Значок категории вместо буквы: свои логотипы сервисов мы не копируем. */
const CAT_ICON: Record<string, React.ReactNode> = {
  chat: <MessageCircle size={22} />,
  social: <Users size={22} />,
  music: <Music size={22} />,
  video: <Film size={22} />,
  work: <Briefcase size={22} />,
  dev: <Code2 size={22} />,
  learn: <BookOpen size={22} />,
  games: <Gamepad2 size={22} />,
  tools: <Wrench size={22} />,
};

function readOpened(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

function remember(id: string) {
  try {
    const o = readOpened();
    o[id] = (o[id] ?? 0) + 1;
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    /* хранилище недоступно — подбор просто не учтёт это открытие */
  }
}

/** Подбор «для вас»: категории, которыми человек уже пользуется, весят больше. */
function recommend(opened: Record<string, number>): CatalogApp[] {
  const weight = new Map<string, number>();
  for (const a of CATALOG) if (opened[a.id]) weight.set(a.cat, (weight.get(a.cat) ?? 0) + opened[a.id]!);
  return [...CATALOG]
    .filter((a) => !opened[a.id])
    .sort((x, y) => (weight.get(y.cat) ?? 0) + y.pop / 100 - ((weight.get(x.cat) ?? 0) + x.pop / 100))
    .slice(0, 6);
}

function AppRow({ a, i }: { a: CatalogApp; i: number }) {
  const open = () => {
    remember(a.id);
    openWeb(a.url, a);
  };
  return (
    <li className="apps-row" style={{ '--i': i } as CSSProperties}>
      <span className="apps-row__icon" style={{ '--c1': a.color[0], '--c2': a.color[1] } as CSSProperties} aria-hidden>
        {CAT_ICON[a.cat] ?? a.name.slice(0, 1)}
      </span>
      <span className="apps-row__text">
        <span className="apps-row__name">
          {a.name}
          <Verified size={15} />
        </span>
        <span className="apps-row__desc">{a.desc}</span>
      </span>
      <button
        type="button"
        className="apps-row__add"
        onClick={async () => {
          remember(a.id);
          if (await openInstaller({ name: a.name, url: a.url, publisher: new URL(a.url).hostname, verified: true, kind: 'web' })) toast({ text: `${a.name} — на рабочем столе`, kind: 'success' });
        }}
        aria-label={`Добавить ${a.name} на рабочий стол`}
        title="На рабочий стол"
      >
        <MonitorDown size={16} />
      </button>
      {a.how === 'api' && (
        <button type="button" className="apps-row__open" onClick={() => void openPath('/chats/connect')} aria-label={`Подключить ${a.name} к чатам Sunnet`}>
          <Link2 size={14} /> К чатам
        </button>
      )}
      <button type="button" className="apps-row__open" onClick={open} aria-label={`Открыть ${a.name}`}>
        Открыть <ExternalLink size={14} />
      </button>
    </li>
  );
}

export function AppsCatalog() {
  const [params] = useSearchParams();
  const [q, setQ] = useState(() => params.get('q') ?? '');
  const [cat, setCat] = useState<string>('all');
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return CATALOG.filter((a) => (cat === 'all' || a.cat === cat) && (!s || `${a.name} ${a.desc} ${a.tags}`.toLowerCase().includes(s))).sort((x, y) => y.pop - x.pop);
  }, [q, cat]);

  const [history, setHistory] = useState(false);
  return (
    <div className="scroll">
      <div className="app-store">
        <header className="app-store__header">
          <h1>Sunnet Store</h1>
          <label className="apps-search">
            <Search size={18} aria-hidden />
            <input id="apps-q" value={q} onChange={(event) => { setQ(event.target.value); setHistory(false); }} placeholder="Найти приложение" aria-label="Найти приложение" autoComplete="off" />
          </label>
        </header>
        <div className="app-store__body">
          <nav className="app-store__nav" aria-label="Категории приложений">
            {[{ id: 'all', label: 'Все приложения' }, ...CATEGORIES].map((entry) => (
              <button key={entry.id} type="button" aria-pressed={!history && cat === entry.id} onClick={() => { setHistory(false); setCat(entry.id); }}>
                {entry.label}
              </button>
            ))}
            <button type="button" onClick={() => setHistory(true)} aria-pressed={history}>История установок</button>
            <button type="button" onClick={() => void openPath('/apps/subscriptions')}>Мои подписки</button>
          </nav>
          <main className="app-store__catalog">
            {history ? (
              <ul className="apps-history">
                {installHistory().slice(0, 30).map((entry) => (
                  <li key={entry.at}><b>{entry.name}</b> · {new Date(entry.at).toLocaleDateString('ru-RU')}</li>
                ))}
              </ul>
            ) : list.length ? (
              <ul className="apps-grid">
                {list.map((app, index) => <AppRow key={app.id} a={app} i={Math.min(index, 12)} />)}
              </ul>
            ) : (
              <p className="apps-empty">Ничего не найдено</p>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
