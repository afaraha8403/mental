import { useEffect, useRef, type ReactNode } from 'react';
import { api, ApiError, type FeedNote, type NoteText, type Person, type Place } from '../api';
import { formatTime, useLoad } from '../hooks';
import { icons } from '../icons';
import { Markdown } from '../markdown';
import { kindOf, KindIcon, noteDay, NoteTime, noteTitle, parseRef, SharingBadge, StatusBadge, Via } from '../notes';
import { Avatar, personName, RepoPicture } from '../people';
import { placeId, shareId, shortName } from '../places';
import { useRepositories } from '../repositories';
import { Link, useQuery } from '../router';
import { useSession } from '../session';
import { CopyButton, EmptyState, LoadError, Skeleton } from '../ui';

/** Reads the note that an address names. */
export const loadNote = (ref: string): Promise<NoteText> => {
  const at = parseRef(ref);
  if (!at) throw new ApiError(404, 'not_found', 'Not a note');
  return 'team' in at ? api.teamNote(at.team, at.author, at.key) : api.note(at.project, at.key);
};

const isGone = (e: unknown): e is ApiError => e instanceof ApiError && (e.status === 404 || e.status === 403 || e.code.startsWith('team_'));

/** Like {@link loadNote}, but null for a note that is gone or that the person cannot read. */
export async function findNote(ref: string): Promise<NoteText | null> {
  try {
    return await loadNote(ref);
  } catch (e) {
    if (isGone(e)) return null;
    throw e;
  }
}

/** What an address of a note opens: the note, or `moved` to its copy in the team space, or `join`, the repository whose team sync the person must join first. */
async function openNote(ref: string): Promise<{ full: NoteText | null; moved?: string; join?: string }> {
  const at = parseRef(ref);
  try {
    return { full: await loadNote(ref) };
  } catch (e) {
    if (!isGone(e)) throw e;
    if (!at) return { full: null };
    if ('team' in at) return { full: null, join: e.code === 'team_not_joined' ? at.team : undefined };
  }
  // A link from a teammate names the note in their own list. The team may have a copy.
  try {
    const to = await api.sharedNote(at.project, at.key);
    return { full: null, moved: `team:${to.repository}:${to.author}:${to.key}` };
  } catch (e) {
    if (!isGone(e)) throw e;
    const { repository } = e.extra;
    return { full: null, join: e.code === 'team_not_joined' && typeof repository === 'string' ? repository : undefined };
  }
}

/** Where a note is from. */
export interface Origin {
  repository?: Pick<Place, 'name'>;
  author?: Person | null;
}

/** Whether a note waits for a person. */
export const isOpen = (n: Pick<NoteText['note'], 'kind' | 'status'>) => n.status === 'open' && (n.kind === 'decision' || n.kind === 'attention');

/** What an agent does with the answer to an open note. Only its author can close it, so a teammate records their own decision. */
function howToAnswer(n: NoteText['note'], author?: Person | null): string {
  // Single quotes, so that a shell runs nothing that a title has in it.
  const title = `'${n.title.replaceAll("'", "'\\''")}'`;
  if (author && !author.me) return `This waits for an answer, and ${author.name ?? 'a teammate'} wrote it. Help me decide. Then record the answer as our decision with \`mental decide\`, and name this note in it.`;
  return `This waits for my answer. Help me decide. Then record it: ${n.kind === 'decision' ? `\`mental decide --title ${title} --body "<why>" --status decided\`` : `\`mental attention --title ${title} --status resolved\``}, and run \`mental sync\`.`;
}

/** A note as plain Markdown with where it is from, to paste into a coding agent. An open one says how to close it. */
export function forAgent({ note: n, text, resume, paths }: NoteText, { repository, author }: Origin = {}): string {
  const from = [
    `${kindOf(n.kind).label}${repository ? ` in ${repository.name}` : ''}`,
    author && !author.me && author.name ? `by ${author.name}` : null,
    formatTime(noteDay(n)),
    n.status && `status: ${n.status}`,
  ];
  return [
    `From my Mental notes. ${from.filter(Boolean).join(', ')}.`,
    `# ${noteTitle(n)}`,
    text.trim(),
    resume && `Next step: ${resume}`,
    paths.length > 0 && `Files: ${paths.join(', ')}`,
    isOpen(n) && howToAnswer(n, author),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * The repository and the author of a note. Its address names them, also when the note is not in the list.
 * `home` is the id of the repository in a link that another person can open.
 */
function useOrigin(ref: string, known?: FeedNote, written?: Person | null): { repository?: Place; author?: Person | null; home?: string } {
  const { load } = useRepositories();
  const { state } = useSession();
  const at = parseRef(ref);
  const id = at && ('team' in at ? at.team : at.project);
  const listed = load.status === 'ready' ? load.data.repositories.find((r) => r.id === id || r.project?.id === id) : undefined;
  const me = at && !('team' in at) && state.status === 'in' ? { id: state.me.account.id, name: state.me.github?.login ?? null, avatar: state.me.github?.avatar ?? null, me: true } : null;
  return { repository: known?.repository ?? (listed && { ...listed, id: placeId(listed) }), author: written ?? known?.author ?? me, home: listed ? shareId(listed) : (id ?? undefined) };
}

/** What a person can do with an open note, because nobody can answer in the web app. */
function Answer({ full, origin }: { full: NoteText; origin: Origin }) {
  const { author } = origin;
  return (
    <section className="answer" aria-label="Needs an answer">
      <h3>This needs an answer</h3>
      <p>{author && !author.me ? `Only ${author.name ?? 'its author'} can close it. Paste it into your coding agent to work out an answer and record it as a decision that the team gets.` : 'Paste it into your coding agent. It helps you decide, records the answer and closes it. The next sync shows that here.'}</p>
      <div className="answer-actions">
        <CopyButton text={forAgent(full, origin)} label="Copy to answer with an agent" className="btn small" icon={icons.agent}>
          Copy to answer with an agent
        </CopyButton>
      </div>
    </section>
  );
}

/** One note with its text. `known` is its line in the list, which is there before the text. `tools` stand at the start of its bar. */
export function Reader({ noteRef: ref, known, focus, tools, onTag }: { noteRef: string; known?: FeedNote; focus: boolean; tools?: ReactNode; onTag: (tag: string) => void }) {
  const [load, reload] = useLoad(() => openNote(ref), 'We could not load this note.');
  const [, setQuery] = useQuery();
  const opened = load.status === 'ready' ? load.data : null;
  const moved = opened?.moved;
  useEffect(() => {
    if (moved) setQuery({ note: moved }, { replace: true });
  }, [moved, setQuery]);
  const loading = load.status === 'loading' || moved !== undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus, load.status]);
  const full = opened?.full ?? null;
  const n = full ? { ...known, ...full.note } : known;
  const origin = useOrigin(ref, known, full?.note.author);
  const { author, repository, home } = origin;
  // Not the address of the page: that can have no note in it, and it has the filters of this person.
  const link = `${window.location.origin}/repositories/${home}/notes?${new URLSearchParams({ note: ref })}`;

  return (
    <article className="reader" aria-label="Note" aria-busy={loading}>
      <div className="reader-bar">
        {tools}
        {full && (
          <span className="reader-actions">
            <CopyButton text={link} label="Copy link" className="btn quiet small" icon={icons.link}>
              Copy link
            </CopyButton>
            <CopyButton text={forAgent(full, origin)} label="Copy for agent" className="btn secondary small" icon={icons.agent}>
              Copy for agent
            </CopyButton>
          </span>
        )}
      </div>
      <div className="reader-page">
        {n && (load.status !== 'ready' || full) && (
          <header className="reader-head">
            <p className="reader-kind">
              <KindIcon kind={n.kind} />
              <strong>{kindOf(n.kind).label}</strong>
              {n.kind === 'attention' && n.topic && <span className="muted">{n.topic}</span>}
              <StatusBadge note={n} />
              <SharingBadge sharing={n.sharing} />
            </p>
            <h2 ref={heading} tabIndex={-1}>
              {noteTitle(n)}
            </h2>
            <div className="reader-by">
              {author && (
                <span className="reader-author">
                  <Avatar src={author.avatar} name={author.name} size={28} />
                  <strong>{personName(author)}</strong>
                </span>
              )}
              <NoteTime note={n} style="full" />
              {repository && (
                <Link to={`/repositories/${repository.id}`} className="reader-place">
                  <RepoPicture repository={repository} size={20} />
                  {shortName(repository.name)}
                </Link>
              )}
              {full?.via && <Via via={full.via} />}
            </div>
          </header>
        )}
        {loading && <Skeleton label="Loading note…" rows={3} />}
        {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
        {!loading &&
          opened &&
          !full &&
          (opened.join ? (
            <EmptyState title="Join the team sync first" icon={icons.users} action={<Link to={`/repositories/${opened.join}/team`} className="btn">Join on the Team tab</Link>}>
              If its author shares this note with the team of this repository, you can read it after you join.
            </EmptyState>
          ) : (
            <EmptyState title="You cannot open this note" icon={icons.lock}>
              It was deleted, it is private to its author, or its author does not share it with you.
            </EmptyState>
          ))}
        {full && (
          <>
            {full.text ? <Markdown text={full.text} /> : <p className="muted">This note has a title and no text.</p>}
            {full.resume && (
              <div className="next-step">
                <h3>
                  {icons.next}
                  Next step
                </h3>
                <p>{full.resume}</p>
              </div>
            )}
            {isOpen(full.note) && <Answer full={full} origin={origin} />}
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
                          {icons.tag}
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
      </div>
    </article>
  );
}
