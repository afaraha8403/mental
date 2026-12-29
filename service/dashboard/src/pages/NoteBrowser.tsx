import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, ApiError, query, type FeedNote, type FeedPage, type MissingTeam, type NoteFilter, type NoteText, type Place } from '../api';
import { describeError, useAction, useLoad, useMedia, useSlash, type Load } from '../hooks';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { Markdown } from '../markdown';
import { byDay, Byline, kindOf, KindIcon, KINDS, NoteTime, noteRef, noteTitle, parseRef, SharingBadge, shortName, StatusBadge, Via } from '../notes';
import { Avatar, personName, RepoPicture } from '../people';
import { Link, useQuery } from '../router';
import { useSession } from '../session';
import { EmptyState, LoadError, Notice, Skeleton } from '../ui';

/** From this width on the list and the note stand side by side. styles.css has the same number. */
const SPLIT = '(min-width: 68rem)';
const TYPING_MS = 250;
const FILTERS = ['q', 'kind', 'status', 'tag', 'by', 'in'] as const;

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

/** The notes that `filter` asks for, page by page. The old list stays on the page while a new one loads. */
function useFeed(filter: NoteFilter) {
  const { expire } = useSession();
  const [state, setState] = useState<Load<FeedPage>>({ status: 'loading' });
  const [busy, setBusy] = useState(true);
  const [tick, setTick] = useState(0);
  const more = useAction();
  const key = query({ ...filter });
  const current = useRef(filter);
  current.current = filter;

  useEffect(() => {
    let live = true;
    setBusy(true);
    api
      .feed(current.current)
      .then(
        (data) => live && setState({ status: 'ready', data }),
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ApiError && e.status === 401) expire();
          else setState({ status: 'error', message: describeError(e, 'We could not load your notes.') });
        },
      )
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [key, tick, expire]);

  const next = state.status === 'ready' ? state.data.next : null;
  const showMore = () =>
    more.run(async () => {
      const page = await api.feed(current.current, next!);
      // Another filter was chosen meanwhile: this page belongs to the list before.
      if (query({ ...current.current }) !== key) return;
      setState((s) => (s.status === 'ready' ? { status: 'ready', data: { ...page, notes: [...s.data.notes, ...page.notes] } } : s));
    }, 'We could not load more notes. Try again.');
  return { state, busy, reload: () => setTick((n) => n + 1), more: { next, showMore, busy: more.busy, error: more.error } };
}

const count = (n: number) => n.toLocaleString();

function Select({ label, value, any, options, onChange }: { label: string; value: string; any: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
  const id = useId();
  if (options.length === 0 && !value) return null;
  return (
    <span className={value ? 'select on' : 'select'}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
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
  );
}

/** Search, kinds, people, status, tag and repository. Each choice goes into the address. */
function Filters({ filter, summary, places, set }: { filter: NoteFilter; summary?: FeedPage['summary']; places?: Pick<Place, 'id' | 'name'>[]; set: (patch: Record<string, string | null>) => void }) {
  const [text, setText] = useState(filter.q ?? '');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const panel = useId();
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

  const people = summary?.people ?? [];
  const statuses = Object.entries(summary?.statuses ?? {}).sort(([a], [b]) => Number(b === 'open') - Number(a === 'open') || a.localeCompare(b));
  const inPanel = [filter.by, filter.status, filter.tag, places && filter.in].filter(Boolean).length;
  return (
    <div className="filters" role="search" aria-label="Notes">
      <div className="filters-row">
        <div className="search">
          {icons.search}
          <input ref={box} type="search" aria-label="Search notes" placeholder="Search notes" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
          <kbd aria-hidden="true">/</kbd>
        </div>
        <div className="chips" role="group" aria-label="Kind">
          {KINDS.map((k) => (
            <button key={k.id} type="button" className="chip" aria-pressed={kinds.includes(k.id)} onClick={() => toggleKind(k.id)}>
              {k.icon}
              {k.many}
              {summary && !filter.q && <span className="chip-count">{count(summary.kinds[k.id] ?? 0)}</span>}
            </button>
          ))}
        </div>
        <button type="button" className="btn secondary filters-toggle" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          {icons.filter}
          Filters{inPanel > 0 && ` (${inPanel})`}
        </button>
      </div>
      <div className="filters-panel" id={panel} data-open={open}>
        {people.length > 1 && (
          <div className="people-filter" role="group" aria-label="Written by">
            {people.map((p) => (
              <button key={p.id} type="button" className="person-chip" aria-pressed={filter.by === p.id} onClick={() => set({ by: filter.by === p.id ? null : p.id })}>
                <Avatar src={p.avatar} name={p.name} size={22} />
                {personName(p)}
              </button>
            ))}
          </div>
        )}
        {places && (
          <Select
            label="Repository"
            any="All repositories"
            value={filter.in ?? ''}
            options={places.map((p) => ({ value: p.id, label: p.name }))}
            onChange={(v) => set({ in: v || null })}
          />
        )}
        <Select label="Status" any="Any status" value={filter.status ?? ''} options={statuses.map(([s, n]) => ({ value: s, label: `${s.charAt(0).toUpperCase()}${s.slice(1)} (${n})` }))} onChange={(v) => set({ status: v || null })} />
        <Select label="Tag" any="Any tag" value={filter.tag ?? ''} options={(summary?.tags ?? []).map((t) => ({ value: t.tag, label: `${t.tag} (${t.count})` }))} onChange={(v) => set({ tag: v || null })} />
      </div>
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
          {n.excerpt && <span className="note-excerpt">
              <Marked text={n.excerpt} words={words} />
            </span>}
          <span className="note-foot">
            <Byline note={n} place={place} style="clock" />
            <span className="row-badges">
              <StatusBadge note={n} />
              <SharingBadge sharing={n.sharing} />
            </span>
          </span>
        </span>
      </Link>
    </li>
  );
}

const loadNote = (ref: string): Promise<NoteText> => {
  const at = parseRef(ref);
  if (!at) throw new ApiError(404, 'not_found', 'Not a note');
  return 'team' in at ? api.teamNote(at.team, at.author, at.key) : api.note(at.project, at.key);
};

/** One note with its text. `known` is its line in the list, which is there before the text. */
function Reader({ noteRef: ref, known, onBack, onTag }: { noteRef: string; known?: FeedNote; onBack?: () => void; onTag: (tag: string) => void }) {
  const [load, reload] = useLoad(async () => {
    try {
      return await loadNote(ref);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.code.startsWith('team_'))) return null;
      throw e;
    }
  }, 'We could not load this note.');
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = onBack !== undefined;
  useEffect(() => {
    if (opened) heading.current?.focus();
  }, [opened, load.status]);
  const full = load.status === 'ready' ? load.data : null;
  const n = full ? { ...known, ...full.note } : known;
  const author = full?.note.author ?? known?.author;

  return (
    <article className="reader" aria-label="Note" aria-busy={load.status === 'loading'}>
      {onBack && (
        <button type="button" className="btn quiet reader-back" onClick={onBack}>
          {icons.back}
          All notes
        </button>
      )}
      {n && (load.status !== 'ready' || full) && (
        <header className="reader-head">
          <div className="reader-kind">
            <KindIcon kind={n.kind} />
            <span>{kindOf(n.kind).label}</span>
            {n.kind === 'attention' && n.topic && <span className="muted">{n.topic}</span>}
            <StatusBadge note={n} />
            <SharingBadge sharing={n.sharing} />
          </div>
          <h2 ref={heading} tabIndex={-1}>
            {noteTitle(n)}
          </h2>
          <div className="reader-by">
            {author && (
              <span className="reader-author">
                <Avatar src={author.avatar} name={author.name} size={24} />
                <strong>{personName(author)}</strong>
              </span>
            )}
            <NoteTime note={n} style="full" />
            {known && (
              <Link to={`/repositories/${known.repository.id}`} className="reader-place">
                <RepoPicture repository={known.repository} size={20} />
                {shortName(known.repository.name)}
              </Link>
            )}
            {full?.via && <Via via={full.via} />}
          </div>
        </header>
      )}
      {load.status === 'loading' && <Skeleton label="Loading note…" rows={3} />}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' && !full && (
        <EmptyState title="This note is not here any more" icon={emoji.notes}>
          It was deleted, or its author no longer shares it with you.
        </EmptyState>
      )}
      {full && (
        <>
          {full.text ? <Markdown text={full.text} /> : <p className="muted">This note has a title and no text.</p>}
          {full.resume && (
            <div className="next-step">
              {icons.next}
              <div>
                <h3>Next step</h3>
                <p>{full.resume}</p>
              </div>
            </div>
          )}
          {(full.paths.length > 0 || full.note.tags.length > 0) && (
            <footer className="reader-foot">
              {full.paths.length > 0 && (
                <div>
                  <h3>Files</h3>
                  <ul className="files">
                    {full.paths.map((p) => (
                      <li key={p}>
                        {icons.file}
                        <span className="mono">{p}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {full.note.tags.length > 0 && (
                <div>
                  <h3>Tags</h3>
                  <div className="tags">
                    {full.note.tags.map((t) => (
                      <button key={t} type="button" className="tag" onClick={() => onTag(t)} aria-label={`Show notes with the tag ${t}`}>
                        {emoji.tag}
                        {t}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </footer>
          )}
        </>
      )}
    </article>
  );
}

/**
 * Search, filters, the list and the note that is open. With `place` only the notes of that repository, else those of
 * every repository, which `places` offers as a filter. The address holds every choice, so Back and a link work.
 */
export function NoteBrowser({ place, places, empty }: { place?: string; places?: Pick<Place, 'id' | 'name'>[]; empty: ReactNode }) {
  const [params, set, href] = useQuery();
  const wide = useMedia(SPLIT);
  const filter: NoteFilter = Object.fromEntries(FILTERS.map((name) => [name, params.get(name) ?? undefined]));
  if (place) filter.in = place;
  const { state, busy, reload, more } = useFeed(filter);
  const data = state.status === 'ready' ? state.data : null;
  const notes = data?.notes ?? [];
  const days = byDay(notes);
  const words = (filter.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const first = days[0]?.notes[0];
  const chosen = params.get('note');
  const open = chosen ?? (wide && first ? noteRef(first) : null);
  const list = useRef<HTMLDivElement>(null);
  const was = useRef<string | null>(null);
  const [grown, setGrown] = useState<number | null>(null);
  const filtered = FILTERS.some((name) => params.get(name) && !(name === 'in' && place));
  const reading = !wide && chosen !== null;

  // A phone shows the list or the note. Back from the note, the focus returns to its line.
  useEffect(() => {
    if (chosen) was.current = chosen;
    else if (was.current && !wide) {
      list.current?.querySelector<HTMLElement>(`[data-ref="${CSS.escape(was.current)}"]`)?.focus();
      was.current = null;
    }
  }, [chosen, wide]);
  // The button of the last page goes away, so the focus moves to the first note that came.
  useEffect(() => {
    if (grown !== null) list.current?.querySelectorAll<HTMLElement>('.note-row')[grown]?.focus();
  }, [grown]);

  const change = (patch: Record<string, string | null>) => set({ ...patch, note: null }, { replace: true });

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('.note-row') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (!step || at < 0) return;
    e.preventDefault();
    rows[at + step]?.focus();
  }

  if (data && data.summary.total === 0 && !filtered && !chosen)
    return (
      <div className="stack">
        <MissingTeams missing={data.missing} />
        {empty}
      </div>
    );
  return (
    <div className="browser" data-reading={reading}>
      <div className="browser-top">
        {data && <MissingTeams missing={data.missing} />}
        <Filters filter={filter} summary={data?.summary} places={places} set={change} />
      </div>
      <div className="browser-list">
        <div className="browser-count">
          <span role="status">
            {state.status === 'loading' || busy ? 'Loading notes…' : data && (filtered ? `${count(notes.length)}${data.next ? '+' : ''} of ${count(data.summary.total)} notes` : `${count(data.summary.total)} ${data.summary.total === 1 ? 'note' : 'notes'}`)}
          </span>
          {filtered && (
            <button type="button" className="btn quiet small" onClick={() => change(Object.fromEntries(FILTERS.map((name) => [name, null])))}>
              {icons.close}
              Clear filters
            </button>
          )}
        </div>
        {state.status === 'loading' && <Skeleton label="Loading notes…" />}
        {state.status === 'error' && <LoadError message={state.message} onRetry={reload} />}
        {data && notes.length === 0 && (
          <EmptyState title="No note matches" icon={emoji.search}>
            Every word must be in the title, the tags or the text. Try fewer words or fewer filters.
          </EmptyState>
        )}
        <div className="days" ref={list} onKeyDown={onKeyDown} aria-busy={busy}>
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
        <div className="browser-note">
          {open ? (
            <Reader key={open} noteRef={open} known={notes.find((n) => noteRef(n) === open)} onBack={reading ? () => set({ note: null }) : undefined} onTag={(tag) => change({ tag })} />
          ) : (
            state.status === 'ready' && <EmptyState title="No note is open" icon={emoji.notes}>Choose one in the list to read it here.</EmptyState>
          )}
        </div>
      )}
    </div>
  );
}
