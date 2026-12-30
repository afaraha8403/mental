import { useId, type ReactNode } from 'react';
import type { FeedNote, Home } from './api';
import { formatAgo } from './hooks';
import { icons } from './icons';
import { byDay, Byline, kindOf, KindIcon, NoteTime, noteRef, noteTitle, StatusBadge, Via } from './notes';
import { Avatar, personName, RepoPicture } from './people';
import { shortName } from './places';
import { Link } from './router';

/** Where a note opens from a page without a list. */
export const readAt = (n: FeedNote) => `/notes?note=${encodeURIComponent(noteRef(n))}`;

/** A titled part of a page, without a frame. */
export function Block({ title, count, action, className, children }: { title: string; count?: number; action?: ReactNode; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={className ? `block ${className}` : 'block'} aria-labelledby={id}>
      <div className="block-head">
        <h2 id={id}>{title}</h2>
        {count !== undefined && count > 0 && <span className="count">{count}</span>}
        {action && <span className="block-action">{action}</span>}
      </div>
      {children}
    </section>
  );
}

/** Open decisions and attention items as cards. They are the only coloured part of a page, because they wait for a person. */
export function OpenItems({ notes, place, to = readAt }: { notes: FeedNote[]; place: boolean; to?: (n: FeedNote) => string }) {
  return (
    <ul className="open-items">
      {notes.map((n) => (
        <li key={noteRef(n)}>
          <Link to={to(n)} className="tile waiting">
            <span className="tile-kind">
              <KindIcon kind={n.kind} />
              <span className="tile-topic">{n.topic ? n.topic : kindOf(n.kind).label}</span>
              <NoteTime note={n} style="ago" />
            </span>
            <span className="tile-title">{noteTitle(n)}</span>
            {n.excerpt && <span className="tile-text">{n.excerpt}</span>}
            <Byline note={n} place={place} style="none" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

interface Burst {
  key: string;
  first: FeedNote;
  notes: FeedNote[];
}

/** Notes that one person wrote in one repository, one after the other. */
export function bursts(notes: FeedNote[]): Burst[] {
  const out: Burst[] = [];
  for (const n of notes) {
    const last = out.at(-1);
    if (last && last.first.author.id === n.author.id && last.first.repository.id === n.repository.id) last.notes.push(n);
    else out.push({ key: noteRef(n), first: n, notes: [n] });
  }
  return out;
}

/** What happened, by day, then by who did it and where. `isNew` marks what the person has not seen. */
export function Stream({ notes, place, to = readAt, isNew }: { notes: FeedNote[]; place: boolean; to?: (n: FeedNote) => string; isNew?: (n: FeedNote) => boolean }) {
  return byDay(notes).map((d) => (
    <section key={d.day} className="stream-day" aria-label={d.day}>
      <h3 className="day">{d.day}</h3>
      <ol className="stream">
        {bursts(d.notes).map((b) => (
          <li key={b.key} className="burst">
            <Avatar src={b.first.author.avatar} name={b.first.author.name} size={32} />
            <div className="burst-body">
              <p className="burst-who">
                <strong>{personName(b.first.author)}</strong>
                {place && (
                  <>
                    {' in '}
                    <Link to={`/repositories/${b.first.repository.id}`}>
                      <RepoPicture repository={b.first.repository} size={18} />
                      {shortName(b.first.repository.name)}
                    </Link>
                  </>
                )}
              </p>
              <ul className="entries">
                {b.notes.map((n) => (
                  <li key={noteRef(n)}>
                    <Link to={to(n)} className="entry">
                      <KindIcon kind={n.kind} label />
                      <span className="entry-main">
                        <span className="entry-title">
                          {noteTitle(n)}
                          {isNew?.(n) && <span className="new">New</span>}
                          {n.status === 'open' && <StatusBadge note={n} />}
                        </span>
                        {n.excerpt && <span className="entry-text">{n.excerpt}</span>}
                      </span>
                      <NoteTime note={n} style="clock" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </section>
  ));
}

/** Who works on what now, as their computers said last. */
export function AtWork({ working, place }: { working: Home['working']; place: boolean }) {
  return (
    <ul className="at-work">
      {working.map((w) => (
        <li key={`${w.repository.id} ${w.person.id}`}>
          <Avatar src={w.person.avatar} name={w.person.name} size={36} />
          <div>
            <p className="at-work-who">
              <strong>{personName(w.person)}</strong>
              <time dateTime={new Date(w.at).toISOString()}>{formatAgo(w.at)}</time>
            </p>
            <p>{w.text ?? 'Has not said what they work on'}</p>
            <p className="at-work-where">
              {place && <Link to={`/repositories/${w.repository.id}`}>{shortName(w.repository.name)}</Link>}
              {w.branch && (
                <span>
                  {icons.branch}
                  <span className="mono">{w.branch}</span>
                </span>
              )}
              {w.via && <Via via={w.via} />}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
