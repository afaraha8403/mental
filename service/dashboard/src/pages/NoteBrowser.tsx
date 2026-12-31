import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FeedNote, FeedPage, MissingTeam, NoteFilter, Place } from '../api';
import { useFeed } from '../feed';
import { useMedia, useSlash } from '../hooks';
import { icons } from '../icons';
import { byDay, Byline, KindIcon, KINDS, NoteTime, noteRef, noteTitle, SharingBadge, StatusBadge } from '../notes';
import { Avatar, personName } from '../people';
import { shortName } from '../places';
import { Link, useQuery } from '../router';
import { EmptyState, LoadError, Notice, Skeleton } from '../ui';
import { NoteBoard, WITH_STATUS } from './NoteBoard';
import { Reader } from './Reader';

/** From this width on the list and the note stand side by side. styles.css has the same number. */
const SPLIT = '(min-width: 64rem)';
const TYPING_MS = 250;
const FILTERS = ['q', 'kind', 'status', 'tag', 'by', 'in'] as const;
type FilterName = (typeof FILTERS)[number];

const MISSING: Record<string, string> = {
  unavailable: 'GitHub did not answer. Try again in a minute.',
  sign_in_again: 'Your GitHub sign-in ended. Sign in with GitHub again.',
  sign_in: 'The organization asks for a new single sign-on session.',
  no_access: 'GitHub says that you cannot push to it now.',
  no_plan: 'It has no plan now.',
  suspended: 'The Mental app is suspended there.',
};

/** Says which team notes are not on the page, and why. */
export function MissingTeams({ missing }: { missing: MissingTeam[] }) {
  return missing.map((m) => (
    <Notice key={m.id}>
      The team notes of <Link to={`/repositories/${m.id}/team`}>{m.name}</Link> are not here now. {MISSING[m.reason] ?? 'Its Team page says why.'}
    </Notice>
  ));
}

const count = (n: number) => n.toLocaleString();
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type Patch = Partial<Record<FilterName | 'note' | 'view', string | null>>;
type Places = Pick<Place, 'id' | 'name'>[];

function Select({ label, value, any, options, onChange }: { label: string; value: string; any: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const id = useId();
  if (options.length === 0 && !value) return null;
  return (
    <div className="filter-field">
      <label htmlFor={id}>{label}</label>
      <span className="select">
        <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{any}</option>
          {value && !options.some((o) => o.value === value) && <option value={value}>{value}</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {icons.chevronDown}
      </span>
    </div>
  );
}

/** The button for the filters that are used less, and their panel. */
function MoreFilters({ filter, summary, places, set }: { filter: NoteFilter; summary?: FeedPage['summary']; places?: Places; set: (patch: Patch) => void }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
  }, [open]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    setOpen(false);
    button.current?.focus();
  }

  const people = summary?.people ?? [];
  const statuses = Object.entries(summary?.statuses ?? {}).sort(([a], [b]) => Number(b === 'open') - Number(a === 'open') || a.localeCompare(b));
  return (
    <div className="more-filters" ref={box} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className="btn secondary compact" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
        {icons.filter}
        <span>Filter</span>
      </button>
      <div className="popover filter-panel" id={panel} hidden={!open}>
        {people.length > 1 && (
          <div className="filter-field" role="group" aria-label="Written by">
            <span className="field-label">Written by</span>
            <div className="people-filter">
              {people.map((p) => (
                <button key={p.id} type="button" className="person" aria-pressed={filter.by === p.id} onClick={() => set({ by: filter.by === p.id ? null : p.id })}>
                  <Avatar src={p.avatar} name={p.name} size={24} />
                  <span>{personName(p)}</span>
                  <span className="count" aria-hidden="true">
                    {count(p.count)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        {places && <Select label="Repository" any="All repositories" value={filter.in ?? ''} options={places.map((p) => ({ value: p.id, label: p.name }))} onChange={(v) => set({ in: v || null })} />}
        <Select label="Status" any="Any status" value={filter.status ?? ''} options={statuses.map(([s, n]) => ({ value: s, label: `${sentence(s)} (${n})` }))} onChange={(v) => set({ status: v || null })} />
        <Select label="Tag" any="Any tag" value={filter.tag ?? ''} options={(summary?.tags ?? []).map((t) => ({ value: t.tag, label: `${t.tag} (${t.count})` }))} onChange={(v) => set({ tag: v || null })} />
      </div>
    </div>
  );
}

/** Search, kinds, more filters and the view, in one row. Each choice goes into the address. */
function Toolbar({ filter, summary, places, view, set }: { filter: NoteFilter; summary?: FeedPage['summary']; places?: Places; view: 'list' | 'board'; set: (patch: Patch) => void }) {
  const [text, setText] = useState(filter.q ?? '');
  const box = useRef<HTMLInputElement>(null);
  const kinds = filter.kind ? filter.kind.split(',') : [];
  const latest = useRef(set);
  latest.current = set;

  // Back, or "Clear filters", changes the address without the box.
  useEffect(() => setText((t) => (t.trim() === (filter.q ?? '') ? t : (filter.q ?? ''))), [filter.q]);
  useEffect(() => {
    if (text.trim() === (filter.q ?? '')) return;
    const timer = setTimeout(() => latest.current({ q: text.trim() || null }), TYPING_MS);
    return () => clearTimeout(timer);
  }, [text, filter.q]);
  useSlash(box);

  function toggleKind(kind: string) {
    const next = kinds.includes(kind) ? kinds.filter((k) => k !== kind) : [...kinds, kind];
    set({ kind: next.join(',') || null });
  }

  const person = summary?.people.find((p) => p.id === filter.by);
  const place = places?.find((p) => p.id === filter.in);
  const active: { name: FilterName; label: string }[] = [
    ...(filter.by ? [{ name: 'by' as const, label: `By ${person ? personName(person).replace('You', 'you') : 'one person'}` }] : []),
    ...(places && filter.in ? [{ name: 'in' as const, label: place ? shortName(place.name) : 'One repository' }] : []),
    ...(filter.status ? [{ name: 'status' as const, label: sentence(filter.status) }] : []),
    ...(filter.tag ? [{ name: 'tag' as const, label: `#${filter.tag}` }] : []),
  ];
  return (
    <div className="toolbar" role="search" aria-label="Notes">
      <div className="toolbar-row">
        <div className="search">
          {icons.search}
          <input ref={box} type="search" aria-label="Search notes" placeholder="Search notes" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
          <kbd aria-hidden="true">/</kbd>
        </div>
        <div className="kinds" role="group" aria-label="Kind">
          {KINDS.filter((k) => view === 'list' || WITH_STATUS.includes(k.id)).map((k) => (
            <button key={k.id} type="button" className="toggle" title={k.many} aria-pressed={kinds.includes(k.id)} onClick={() => toggleKind(k.id)}>
              {k.icon}
              <span className="toggle-label">{k.many}</span>
              {summary && !filter.q && <span className="toggle-count">{count(summary.kinds[k.id] ?? 0)}</span>}
            </button>
          ))}
        </div>
        <MoreFilters filter={filter} summary={summary} places={places} set={set} />
        <div className="segment" role="group" aria-label="View">
          {(['list', 'board'] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => set(v === 'list' ? { view: null } : { view: v, kind: kinds.filter((k) => WITH_STATUS.includes(k)).join(',') || null })}>
              {icons[v]}
              <span>{sentence(v)}</span>
            </button>
          ))}
        </div>
      </div>
      {active.length > 0 && (
        <div className="active-filters">
          {active.map((f) => (
            <button key={f.name} type="button" className="active-filter" aria-label={`Remove filter: ${f.label}`} onClick={() => set({ [f.name]: null })}>
              {f.label}
              {icons.close}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** `text` with the words of a search marked in it. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return text;
  const any = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  return text.split(any).map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part));
}

function Row({ note: n, place, selected, to, words }: { note: FeedNote; place: boolean; selected: boolean; to: string; words: string[] }) {
  return (
    <li>
      <Link to={to} className="note-row" aria-current={selected ? 'true' : undefined} data-ref={noteRef(n)}>
        <KindIcon kind={n.kind} label />
        <span className="note-main">
          <span className="note-title">
            <Marked text={noteTitle(n)} words={words} />
          </span>
          {n.excerpt && (
            <span className="note-excerpt">
              <Marked text={n.excerpt} words={words} />
            </span>
          )}
          <span className="note-foot">
            <Byline note={n} place={place} style="none" />
            <NoteTime note={n} style="clock" />
            <span className="note-badges">
              <StatusBadge note={n} />
              <SharingBadge sharing={n.sharing} small />
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

/** `j` and `k` go to the next and the previous note, as in many readers. */
function useStepKeys(step: (by: 1 | -1) => void) {
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      if ((e.key !== 'j' && e.key !== 'k') || e.ctrlKey || e.metaKey || e.altKey || at?.closest('input, textarea, select, dialog, [contenteditable]')) return;
      latest.current(e.key === 'j' ? 1 : -1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/**
 * Search, filters, the notes as a list or a board, and the note that is open. With `place` only the notes of that
 * repository, else those of every repository, which `places` offers as a filter. The address holds every choice, so
 * Back and a link work.
 */
export function NoteBrowser({ place, places, empty, notice }: { place?: string; places?: Places; empty: ReactNode; notice?: ReactNode }) {
  const [params, set, href] = useQuery();
  const wide = useMedia(SPLIT);
  const view = params.get('view') === 'board' ? 'board' : 'list';
  const filter: NoteFilter = Object.fromEntries(FILTERS.map((name) => [name, params.get(name) ?? undefined]));
  if (place) filter.in = place;
  const { state, busy, reload, more } = useFeed(filter);
  const data = state.status === 'ready' ? state.data : null;
  const notes = data?.notes ?? [];
  const days = byDay(notes);
  const order = days.flatMap((d) => d.notes.map(noteRef));
  const words = (filter.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const chosen = params.get('note');
  // The first note opens by itself, and stays open when newer ones arrive above it.
  const first = useRef<{ list: string; ref: string } | null>(null);
  const of = JSON.stringify(filter);
  if (!busy && order[0] && (first.current?.list !== of || !order.includes(first.current.ref))) first.current = { list: of, ref: order[0] };
  const auto = first.current && order.includes(first.current.ref) ? first.current.ref : (order[0] ?? null);
  const open = chosen ?? (wide && view === 'list' ? auto : null);
  const at = open ? order.indexOf(open) : -1;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const was = useRef<string | null>(null);
  const [grown, setGrown] = useState<number | null>(null);
  const [bare, setBare] = useState<ReadonlySet<string>>(new Set());
  const filtered = FILTERS.some((name) => params.get(name) && !(name === 'in' && place));
  const reading = chosen !== null && (!wide || view === 'board');

  // The note can cover the list. Back from it, the focus returns to its line.
  useEffect(() => {
    if (chosen) was.current = chosen;
    else if (was.current && (!wide || view === 'board')) {
      box.current?.querySelector<HTMLElement>(`[data-ref="${CSS.escape(was.current)}"]`)?.focus();
      was.current = null;
    }
  }, [chosen, wide, view]);
  const over = view === 'board' && chosen !== null;
  const close = useRef(() => {});
  close.current = () => set({ note: null });
  useEffect(() => {
    if (!over) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [over]);
  // The button of the last page goes away, so the focus moves to the first note that came.
  useEffect(() => {
    if (grown !== null) list.current?.querySelectorAll<HTMLElement>('.note-row')[grown]?.focus();
  }, [grown]);

  const change = (patch: Patch) => set({ note: null, ...patch }, { replace: true });
  const isBare = useCallback((status: string, now: boolean) => {
    setBare((old) => {
      if (old.has(status) === now) return old;
      const next = new Set(old);
      now ? next.add(status) : next.delete(status);
      return next;
    });
  }, []);

  const goTo = (ref: string) => {
    set({ note: ref }, { replace: true });
    list.current?.querySelector(`[data-ref="${CSS.escape(ref)}"]`)?.scrollIntoView?.({ block: 'nearest' });
  };
  const [ahead, setAhead] = useState<string | null>(null);
  const step = (by: 1 | -1) => {
    if (view === 'board' || at < 0) return;
    const to = order[at + by];
    if (to) goTo(to);
    else if (by === 1 && more.next !== null && !more.busy) {
      setAhead(order[at]!);
      void more.showMore().then((ok) => !ok && setAhead(null));
    }
  };
  // The step past the last loaded note, once the next page is there.
  useEffect(() => {
    const to = ahead === null ? undefined : order[order.indexOf(ahead) + 1];
    if (!to) return;
    setAhead(null);
    if (open === ahead) goTo(to);
  }, [ahead, order.length]);
  useStepKeys(step);

  function onKeyDown(e: KeyboardEvent) {
    const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('.note-row') ?? [])];
    const from = rows.indexOf(document.activeElement as HTMLElement);
    if (!by || from < 0) return;
    e.preventDefault();
    rows[from + by]?.focus();
  }

  if (data && data.summary.total === 0 && !filtered && !chosen)
    return (
      <div className="body">
        {notice}
        <MissingTeams missing={data.missing} />
        {empty}
      </div>
    );

  const tools = (
    <>
      {reading && (
        <button type="button" className="btn quiet small" onClick={() => set({ note: null })}>
          {icons.back}
          {view === 'board' ? 'Board' : 'All notes'}
        </button>
      )}
      {view === 'list' && at >= 0 && (
        <span className="stepper">
          <button type="button" className="icon-btn small" aria-label="Previous note" aria-keyshortcuts="k" title="Previous note (k)" disabled={at === 0} onClick={() => step(-1)}>
            {icons.chevronUp}
          </button>
          <button type="button" className="icon-btn small" aria-label="Next note" aria-keyshortcuts="j" title="Next note (j)" disabled={at === order.length - 1 && (more.next === null || more.busy)} onClick={() => step(1)}>
            {icons.chevronDown}
          </button>
          <span className="stepper-at">
            {at + 1} / {data && !filtered ? count(data.summary.total) : `${order.length}${data?.next ? '+' : ''}`}
          </span>
        </span>
      )}
    </>
  );
  const note = open && <Reader key={open} noteRef={open} known={notes.find((n) => noteRef(n) === open)} focus={reading} tools={tools} onTag={(tag) => change({ tag })} />;

  return (
    <div className="browser" data-view={view} data-reading={reading} ref={box}>
      <Toolbar filter={filter} summary={data?.summary} places={places} view={view} set={change} />
      {(notice || (data && data.missing.length > 0)) && (
        <div className="browser-notices">
          {notice}
          {data && <MissingTeams missing={data.missing} />}
        </div>
      )}
      {view === 'board' ? (
        <div className="panes board-panes">
          {data ? (
            <NoteBoard statuses={Object.keys(data.summary.statuses)} filter={filter} filtered={filtered} place={!place} open={chosen} href={(ref) => href({ note: ref })} empty={bare} onEmpty={isBare} />
          ) : state.status === 'error' ? (
            <LoadError message={state.message} onRetry={reload} />
          ) : (
            <Skeleton label="Loading notes…" />
          )}
          {note && <div className="note-pane over">{note}</div>}
        </div>
      ) : (
        <div className="panes">
          <div className="list-pane">
            <div className="list-head">
              <p className="list-count" role="status">
                {state.status === 'loading' || busy ? 'Loading notes…' : data && (filtered ? `${count(notes.length)}${data.next ? '+' : ''} of ${count(data.summary.total)} notes` : `${count(data.summary.total)} ${data.summary.total === 1 ? 'note' : 'notes'}`)}
              </p>
              {filtered && (
                <button type="button" className="btn quiet small" onClick={() => change(Object.fromEntries(FILTERS.map((name) => [name, null])))}>
                  Clear filters
                </button>
              )}
            </div>
            {state.status === 'loading' && <Skeleton label="Loading notes…" />}
            {state.status === 'error' && <LoadError message={state.message} onRetry={reload} />}
            {data && notes.length === 0 && (
              <EmptyState title="No note matches" icon={icons.search}>
                Every word must be in the title, the tags or the text. Try fewer words or fewer filters.
              </EmptyState>
            )}
            <div ref={list} onKeyDown={onKeyDown} aria-busy={busy}>
              {days.map((d) => (
                <section key={d.day} aria-label={d.day}>
                  <h2 className="day">{d.day}</h2>
                  <ul className="notes">
                    {d.notes.map((n) => (
                      <Row key={noteRef(n)} note={n} place={!place} selected={open === noteRef(n)} to={href({ note: noteRef(n) })} words={words} />
                    ))}
                  </ul>
                </section>
              ))}
              {more.error && (
                <p role="alert" className="error">
                  {more.error}
                </p>
              )}
              {more.next !== null && (
                <button type="button" className="btn secondary show-more" disabled={more.busy} onClick={() => void more.showMore().then((ok) => ok && setGrown(notes.length))}>
                  {icons.chevronDown}
                  {more.busy ? 'Loading…' : 'Show more'}
                </button>
              )}
            </div>
          </div>
          {(wide || reading) && (
            <div className="note-pane">
              {note || (state.status === 'ready' && notes.length > 0 && <EmptyState title="No note is open" icon={icons.notes}>Choose one in the list to read it here.</EmptyState>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
