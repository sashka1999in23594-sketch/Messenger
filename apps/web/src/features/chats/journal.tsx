/**
 * Канал как журнал: обложка с названием во всю ширину, выпуски с крупными заголовками
 * и числом на полях. Ничего общего со списком сообщений чата.
 */
import type { ReactNode } from 'react';
import type { ChatSummary } from '@omni/shared';
import { compactNumber, plural } from '../../shared/lib/format';

/** Оттенок обложки постоянен для канала */
export const coverHue = (seed: string) => [...seed].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** Заголовок выпуска — первая строка или первое предложение, остальное — текст. */
export function splitHeadline(text: string): [string | null, string] {
  const line = text.indexOf('\n');
  if (line > 0 && line <= 110) return [text.slice(0, line).trim(), text.slice(line + 1).trim()];
  if (line < 0 && text.length <= 80) return [text, ''];
  const end = /[.!?…](?=\s)/.exec(text.slice(0, 100))?.index;
  return end && end > 12 ? [text.slice(0, end + 1), text.slice(end + 1).trim()] : [null, text];
}

export function JournalCover({ title, handle, description, cover, readers, seed, action }: { title: string; handle?: string | null; description?: string | null; cover?: string | null; readers?: number; seed: string; action?: ReactNode }) {
  return (
    <header className="journal-cover" style={{ '--cover-hue': coverHue(seed) } as React.CSSProperties}>
      {cover && <img className="journal-cover__art" src={cover} alt="" />}
      <div className="journal-cover__text">
        <h1 className="journal-cover__title" aria-label={title}>
          {title.split(' ').map((word, i) => (
            <span key={`${word}-${i}`} style={{ animationDelay: `${i * 60}ms` }}>
              {word}{' '}
            </span>
          ))}
        </h1>
        {description && <p className="journal-cover__lead">{description}</p>}
        <div className="journal-cover__foot">
          {handle && <span>@{handle}</span>}
          {readers !== undefined && readers > 0 && (
            <span>
              {plural(readers, 'Читает', 'Читают', 'Читают')} {compactNumber(readers)}
            </span>
          )}
          {action}
        </div>
      </div>
    </header>
  );
}

export const ChannelCover = ({ chat }: { chat: ChatSummary }) => (
  <JournalCover title={chat.title} handle={chat.handle} description={chat.description} cover={chat.avatarUrl} readers={chat.memberCount} seed={chat.id} />
);

export function IssueDate({ at }: { at: string }) {
  const d = new Date(at);
  return (
    <time className="issue-date" dateTime={at}>
      <b>{d.getDate()}</b>
      {d.toLocaleDateString('ru', { month: 'short' }).replace('.', '')}
    </time>
  );
}
