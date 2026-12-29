import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type NotePage, type NoteRow, type OwnNote } from '../api';
import { formatDate, formatTime, useAction, useLoad, type Load } from '../hooks';
import { Badge, EmptyState, LoadError } from '../ui';

const KIND: Record<NoteRow['kind'], string> = { hop: 'Journal', decision: 'Decision', attention: 'Attention', note: 'Note' };

/** A journal entry has only its day, which must not move with the time zone. */
const when = (at: string) => (at.length === 10 ? formatDate(new Date(`${at}T00:00`).getTime()) : formatTime(Date.parse(at)));

/** A list of notes that grows page by page. Render `more` below the list; the focus moves to the notes that came. */
export function useNotePages<T extends NoteRow>(fetchPage: (before?: number) => Promise<NotePage<T>>, fallback: string) {
  const [load, reload] = useLoad(() => fetchPage(), fallback);
  const [older, setOlder] = useState<NotePage<T> | null>(null);
  const [firstNew, setFirstNew] = useState<number | null>(null);
  const more = useAction();
  const list = useRef<HTMLUListElement>(null);
  // The button goes away with the last page.
  useEffect(() => {
    if (firstNew !== null) (list.current?.children[firstNew] as HTMLElement | undefined)?.focus();
  }, [firstNew]);
  const notes = load.status === 'ready' ? [...load.data.notes, ...(older?.notes ?? [])] : [];
  const next = older ? older.next : load.status === 'ready' ? load.data.next : null;

  async function showMore() {
    await more.run(async () => {
      const page = await fetchPage(next!);
      setOlder({ notes: [...(older?.notes ?? []), ...page.notes], next: page.next });
      setFirstNew(notes.length);
    }, 'We could not load more notes. Try again.');
  }

  return {
    load: load as Load<unknown>,
    notes,
    list,
    reload: () => {
      setOlder(null);
      setFirstNew(null);
      reload();
    },
    more: (
      <>
        {more.error && (
          <p role="alert" className="error">
            {more.error}
          </p>
        )}
        {next !== null && (
          <div className="actions">
            <button type="button" className="btn secondary" disabled={more.busy} onClick={() => void showMore()}>
              {more.busy ? 'Loading…' : 'Show more'}
            </button>
          </div>
        )}
      </>
    ),
  };
}

/** The title of a note with its kind and time. With `author`, the person who wrote it comes first. */
export function NoteTitle({ note: n, author }: { note: NoteRow; author?: string }) {
  return (
    <span className="row-main">
      <span className="row-title">{n.title}</span>
      <span className="row-sub">
        {author && `${author} · `}
        {KIND[n.kind]} · <time dateTime={n.at}>{when(n.at)}</time>
      </span>
    </span>
  );
}

function Pages<T extends NoteRow>({ pages, intro, empty, author, badges }: { pages: ReturnType<typeof useNotePages<T>>; intro: ReactNode; empty: ReactNode; author?: (n: T) => string; badges?: (n: T) => ReactNode }) {
  if (pages.load.status === 'loading') return <p role="status">Loading notes…</p>;
  if (pages.load.status === 'error') return <LoadError message={pages.load.message} onRetry={pages.reload} />;
  if (pages.notes.length === 0) return empty;
  return (
    <div className="stack">
      <p className="muted">{intro}</p>
      <ul className="rows" aria-label="Notes" ref={pages.list}>
        {pages.notes.map((n) => (
          <li key={`${author?.(n) ?? ''} ${n.key}`} tabIndex={-1}>
            <NoteTitle note={n} author={author?.(n)} />
            <span className="row-badges">
              {n.status && <Badge>{n.status}</Badge>}
              {badges?.(n)}
            </span>
          </li>
        ))}
      </ul>
      {pages.more}
    </div>
  );
}

/** Says who gets a note. `joined`: the person takes part in the team sync now. */
export function SharingBadge({ note, joined }: { note: OwnNote; joined: boolean }) {
  if (note.sharing === 'team') return <Badge tone="ok">Shared</Badge>;
  if (note.sharing === 'earlier') return <Badge tone="warn">Shared earlier</Badge>;
  return joined && note.sharing === 'private' ? <Badge>Private</Badge> : null;
}

/** The person's own notes of a project. `joined`: also says which ones the team gets. */
export function OwnNotes({ project, joined }: { project: string; joined: boolean }) {
  const pages = useNotePages((before) => api.notes(project, { before }), 'We could not load your notes.');
  return (
    <Pages
      pages={pages}
      intro={
        <>
          {joined ? 'Your team gets the notes marked Shared.' : 'What you write here is not shared with anyone now.'}
          {pages.notes.some((n) => n.sharing === 'earlier') && ' Shared earlier means: the team still has the version from your last time in the team sync, not your later changes.'}
          {joined && ' The others are only yours.'} The last synced come first. To read one, run{' '}
          <code>mental dashboard</code> on your computer.
        </>
      }
      empty={<EmptyState title="No notes here yet">Notes that you write with Mental in this repository show up here after the next sync.</EmptyState>}
      badges={(n) => <SharingBadge note={n} joined={joined} />}
    />
  );
}

/** What the team of a repository shares, each note with its author. */
export function TeamNotes({ repository }: { repository: string }) {
  const pages = useNotePages((before) => api.teamNotes(repository, before), 'We could not load the notes of the team.');
  return (
    <Pages
      pages={pages}
      intro="Everything that the people in this team sync share, with your own shared notes. The last shared come first. Your agent hears about the ones that relate to its work."
      empty={<EmptyState title="The team shares no notes yet">What someone writes after they joined shows up here after their next sync.</EmptyState>}
      author={(n) => (n.author.me ? 'You' : (n.author.name ?? 'Someone'))}
    />
  );
}
