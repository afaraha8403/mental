import type { ReactNode } from 'react';
import type { FeedNote, NoteKind, NoteRow, PlaceSummary, Sharing } from './api';
import { formatAgo, formatClock, formatDate, formatDay, formatTime } from './hooks';
import { emoji } from './emoji';
import { agentMarks, icons } from './icons';
import { Avatar, personName } from './people';
import { shortName } from './places';
import { Badge } from './ui';

/** The kinds of notes, in the order of the filters. */
export const KINDS: { id: NoteKind; label: string; many: string; icon: ReactNode }[] = [
  { id: 'hop', label: 'Journal', many: 'Journal', icon: emoji.journal },
  { id: 'decision', label: 'Decision', many: 'Decisions', icon: emoji.decision },
  { id: 'attention', label: 'Attention', many: 'Attention', icon: emoji.attention },
  { id: 'note', label: 'Note', many: 'Notes', icon: emoji.note },
];
export const kindOf = (kind: NoteKind) => KINDS.find((k) => k.id === kind) ?? KINDS[3]!;

/** The sign of a kind, the same as in the CLI. The name of the kind stands beside it, or is read out with `label`. */
export function KindIcon({ kind, label = false }: { kind: NoteKind; label?: boolean }) {
  return (
    <span className={`kind kind-${kind}`} title={label ? kindOf(kind).label : undefined}>
      {kindOf(kind).icon}
      {label && <span className="sr-only">{kindOf(kind).label}: </span>}
    </span>
  );
}

const JOURNAL_TIME = /^(\d{1,2}):(\d\d)\s*[—–-]\s+(?=\S)/;

/** The title without the time that the CLI writes in front of a journal entry. */
export const noteTitle = (n: NoteRow): string => (n.kind === 'hop' ? n.title.replace(JOURNAL_TIME, '') : n.title);

const HOUR = 60 * 60 * 1000;

/**
 * The day of a note where it was written, as a local time. A journal entry has only a day and the clock of its
 * writer. When that is later than its sync, the writer is in another time zone, some whole hours ahead.
 */
export function noteDay(n: NoteRow): number {
  if (n.at.length !== 10) return Date.parse(n.at);
  const [, h = '0', m = '0'] = JOURNAL_TIME.exec(n.title) ?? [];
  const clock = `${n.at}T${h.padStart(2, '0')}:${m}`;
  const at = new Date(clock).getTime() || new Date(`${n.at}T00:00`).getTime();
  // The server gives the clock as UTC when the sync was long after the day, and then it says nothing.
  const ahead = n.written_at === Date.parse(`${clock}Z`) ? 0 : at - n.written_at;
  return ahead > HOUR / 12 ? at - Math.ceil(ahead / HOUR) * HOUR : at;
}

/** When something was written here last. A place without notes counts from its last sync. */
export const lastUsed = (place?: PlaceSummary) => (place?.latest ? noteDay(place.latest) : (place?.last_at ?? 0));

const hasClock = (n: NoteRow) => n.at.length !== 10 || JOURNAL_TIME.test(n.title);

/** When a note was written. `clock`: only the time of day, for a list that is grouped by day. */
export function NoteTime({ note, style }: { note: NoteRow; style: 'clock' | 'ago' | 'full' }) {
  const at = noteDay(note);
  const text = style === 'clock' ? (hasClock(note) ? formatClock(at) : '') : style === 'ago' ? (hasClock(note) ? formatAgo(at) : formatDate(at)) : hasClock(note) ? formatTime(at) : formatDate(at);
  return text ? <time dateTime={note.at}>{text}</time> : null;
}

/** Notes under the day they were written, the last first. The server orders journal entries by UTC, which can differ from the clock that they show. */
export function byDay<T extends NoteRow>(notes: T[]): { day: string; notes: T[] }[] {
  const days = new Map<number, T[]>();
  for (const n of notes) {
    const day = new Date(noteDay(n)).setHours(0, 0, 0, 0);
    days.set(day, [...(days.get(day) ?? []), n]);
  }
  return [...days].sort(([a], [b]) => b - a).map(([day, list]) => ({ day: formatDay(day), notes: list.sort((x, y) => noteDay(y) - noteDay(x)) }));
}

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'neutral'> = { open: 'warn', decided: 'ok', accepted: 'ok', resolved: 'ok' };

/** The status of a decision or an attention item. */
export function StatusBadge({ note }: { note: NoteRow }) {
  if (!note.status || (note.kind !== 'decision' && note.kind !== 'attention')) return null;
  return <Badge tone={STATUS_TONE[note.status] ?? 'neutral'}>{note.status}</Badge>;
}

/** Says who gets one of the viewer's own notes. Nothing for one that is only theirs without a mark. `small`: only the sign, with the words for a screen reader. */
export function SharingBadge({ sharing, small = false }: { sharing?: Sharing; small?: boolean }) {
  if (small && (sharing === 'team' || sharing === 'private')) {
    const text = sharing === 'team' ? 'Shared' : 'Private';
    return (
      <span className="sharing" title={text}>
        {sharing === 'team' ? icons.users : icons.lock}
        <span className="sr-only">{text}</span>
      </span>
    );
  }
  if (sharing === 'team') return <Badge icon={icons.users}>Shared</Badge>;
  if (sharing === 'earlier')
    return (
      <Badge tone="warn" icon={icons.users}>
        Shared earlier
      </Badge>
    );
  return sharing === 'private' ? <Badge icon={icons.lock}>Private</Badge> : null;
}

/** The app that wrote something, with its mark when Mental has one. */
export function Via({ via }: { via: string }) {
  const agent = agentMarks.find((a) => a.id === via) ?? (via === 'codex' ? { name: 'Codex', mark: icons.terminal } : undefined);
  return (
    <span className="via">
      {agent ? agent.mark : icons.terminal}
      {agent?.name ?? via}
    </span>
  );
}

/** How many notes there are of each kind. `total`: the sum, with the kinds for a pointer and a screen reader. */
export function KindCounts({ kinds, total = false }: { kinds: Partial<Record<NoteKind, number>>; total?: boolean }) {
  const some = KINDS.filter((k) => kinds[k.id]);
  if (total) {
    const sum = some.reduce((n, k) => n + kinds[k.id]!, 0);
    return (
      <span className="kind-total" title={some.map((k) => `${kinds[k.id]} ${k.many.toLowerCase()}`).join(', ')}>
        {sum}
        <span className="sr-only"> {sum === 1 ? 'note' : 'notes'}</span>
      </span>
    );
  }
  return (
    <span className="kind-counts">
      {some.map((k) => (
        <span key={k.id} title={k.many}>
          {k.icon}
          {kinds[k.id]}
          <span className="sr-only"> {k.many}, </span>
        </span>
      ))}
    </span>
  );
}

/** Who wrote a note, where and when, as one line. */
export function Byline({ note: n, place, style }: { note: FeedNote; place: boolean; style: 'clock' | 'ago' | 'none' }) {
  return (
    <span className="byline">
      <Avatar src={n.author.avatar} name={n.author.name} size={18} />
      <span>{personName(n.author)}</span>
      {place && <span className="byline-place">{shortName(n.repository.name)}</span>}
      {style !== 'none' && <NoteTime note={n} style={style} />}
    </span>
  );
}

/** The address part that names one note: whose list it is in, and its key. */
export const noteRef = (n: FeedNote): string => (n.team ? `team:${n.team}:${n.author.id}:${n.key}` : `own:${n.repository.id}:${n.key}`);

/** Reads what {@link noteRef} wrote; null for anything else. */
export function parseRef(ref: string | null): { project: string; key: string } | { team: string; author: string; key: string } | null {
  const [kind, id, ...rest] = (ref ?? '').split(':');
  if (kind === 'own' && id && rest.length > 0) return { project: id, key: rest.join(':') };
  if (kind === 'team' && id && rest.length > 1) return { team: id, author: rest[0]!, key: rest.slice(1).join(':') };
  return null;
}
