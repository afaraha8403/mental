import { useEffect } from 'react';
import type { NoteFilter } from '../api';
import { useFeed } from '../feed';
import { icons } from '../icons';
import { Byline, KindIcon, noteRef, noteTitle } from '../notes';
import { Link } from '../router';
import { EmptyState, LoadError, Skeleton } from '../ui';

/** The statuses of decisions and attention items, in the order that work goes through them. Others stand at the end. */
const ORDER = ['open', 'later', 'decided', 'accepted', 'resolved', 'superseded', 'obsolete'];
/** The kinds that a board can show. */
export const WITH_STATUS = ['decision', 'attention'];

const rank = (status: string) => (ORDER.indexOf(status) + 1 || ORDER.length + 1);
const title = (status: string) => status.charAt(0).toUpperCase() + status.slice(1);

function Column({ status, filter, place, open, href, onEmpty }: { status: string; filter: NoteFilter; place: boolean; open: string | null; href: (ref: string) => string; onEmpty: (status: string, empty: boolean) => void }) {
  const { state, reload, more } = useFeed({ ...filter, status });
  const notes = state.status === 'ready' ? state.data.notes : [];
  const empty = state.status === 'ready' && notes.length === 0;
  useEffect(() => onEmpty(status, empty), [onEmpty, status, empty]);
  if (empty) return null;
  return (
    <section className="column" data-status={status} aria-label={title(status)}>
      <h2>
        {title(status)}
        {state.status === 'ready' && (
          <span className="count">
            {notes.length}
            {more.next !== null && '+'}
          </span>
        )}
      </h2>
      {state.status === 'loading' && <Skeleton label={`Loading ${status}…`} rows={3} />}
      {state.status === 'error' && <LoadError message={state.message} onRetry={reload} />}
      <ul className="column-cards">
        {notes.map((n) => (
          <li key={noteRef(n)}>
            <Link to={href(noteRef(n))} className="tile" data-ref={noteRef(n)} aria-current={open === noteRef(n) ? 'true' : undefined}>
              <span className="tile-title">
                <KindIcon kind={n.kind} label />
                {noteTitle(n)}
              </span>
              {n.excerpt && <span className="tile-text">{n.excerpt}</span>}
              <Byline note={n} place={place} style="ago" />
            </Link>
          </li>
        ))}
        {more.next !== null && (
          <li>
            <button type="button" className="btn quiet small" disabled={more.busy} onClick={() => void more.showMore()}>
              {icons.chevronDown}
              {more.busy ? 'Loading…' : 'Show more'}
            </button>
          </li>
        )}
      </ul>
      {more.error && (
        <p role="alert" className="error">
          {more.error}
        </p>
      )}
    </section>
  );
}

/** Decisions and attention items in a column for each status. `statuses` are those that exist before the filter, and `open` is the note that is open. */
export function NoteBoard({ statuses, filter, filtered, place, open, href, empty, onEmpty }: { statuses: string[]; filter: NoteFilter; filtered: boolean; place: boolean; open: string | null; href: (ref: string) => string; empty: ReadonlySet<string>; onEmpty: (status: string, empty: boolean) => void }) {
  const kinds = (filter.kind?.split(',') ?? WITH_STATUS).filter((k) => WITH_STATUS.includes(k));
  const columns = [...(filter.status ? [filter.status] : statuses)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const nothing = kinds.length === 0 || columns.every((c) => empty.has(c));
  return (
    <>
      {/* The columns stay in the page while they are empty, because each one reads its own notes. */}
      <div className="board" tabIndex={0} role="group" aria-label="Board by status" hidden={nothing}>
        {kinds.length > 0 && columns.map((c) => <Column key={c} status={c} filter={{ ...filter, kind: kinds.join(',') }} place={place} open={open} href={href} onEmpty={onEmpty} />)}
      </div>
      {nothing && (
        <EmptyState title={filtered ? 'No decision or attention item matches' : 'Nothing to put on the board'} icon={icons.board}>
          {filtered ? 'Try fewer words or fewer filters.' : 'The board shows decisions and attention items by status. Journal entries and notes have none, so they are only in the list.'}
        </EmptyState>
      )}
    </>
  );
}
