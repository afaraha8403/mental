import { Activity } from '../activity';
import { api, type FeedNote, type FeedPage, type Home, type NoteText, type PlaceSummary, type Repository } from '../api';
import { AtWork, Block, OpenItems, Stream } from '../blocks';
import { useKept, useLoad, useReturn } from '../hooks';
import { icons } from '../icons';
import { Byline, KINDS, noteRef, noteTitle } from '../notes';
import { placeId } from '../places';
import { useRepositories } from '../repositories';
import { Link } from '../router';
import { CopyButton, EmptyState, LoadError, Skeleton } from '../ui';
import { MissingTeams } from './NoteBrowser';
import { findNote, forAgent, isOpen } from './Reader';

const OPEN_SHOWN = 4;
const RECENT_SHOWN = 10;
const DECISIONS_SHOWN = 5;

interface Stand {
  page: FeedPage;
  /** The newest journal entry, which says where the work stopped. */
  last: { line: FeedNote; full: NoteText } | null;
}

async function standOf(id: string): Promise<Stand> {
  const page = await api.feed({ in: id });
  // A page is the newest 50 notes. An older entry still says where the work stopped.
  const line = page.notes.find((n) => n.kind === 'hop') ?? (page.summary.kinds.hop ? (await api.feed({ in: id, kind: 'hop' }).catch(() => null))?.notes[0] : undefined);
  // The page is complete without the full text, so a failure here takes nothing else away.
  const full = line ? await findNote(noteRef(line)).catch(() => null) : null;
  return { page, last: line && full ? { line, full } : null };
}

/** Where the last piece of work stopped, and what comes next. */
function PickUp({ last: { line, full }, to }: { last: NonNullable<Stand['last']>; to: string }) {
  return (
    <section className="pick-up" aria-label="Pick up here">
      <p className="overline">
        {icons.next}
        {full.resume ? 'Pick up here' : 'Last entry in the journal'}
      </p>
      <p className="pick-up-text">{full.resume ?? noteTitle(line)}</p>
      {full.resume && (
        <p className="pick-up-from">
          After <Link to={to}>{noteTitle(line)}</Link>
        </p>
      )}
      <div className="pick-up-foot">
        <Byline note={line} place={false} style="ago" />
        <span className="pick-up-actions">
          <Link to={to} className="btn quiet small">
            Read the entry
          </Link>
          <CopyButton text={forAgent(full, line)} label="Copy for agent" className="btn small" icon={icons.agent}>
            Copy for agent
          </CopyButton>
        </span>
      </div>
    </section>
  );
}

function Counts({ kinds, base }: { kinds: Record<string, number>; base: string }) {
  return (
    <ul className="figures">
      {KINDS.map((k) => (
        <li key={k.id}>
          <Link to={`${base}?kind=${k.id}`}>
            <strong>{kinds[k.id] ?? 0}</strong>
            <span>
              {k.icon}
              {k.many}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** What stands in a repository: the next step, what is open, what was decided, who is at work and what happened. */
export function RepositoryOverview({ repository: r, base }: { repository: Repository; base: string }) {
  const id = placeId(r);
  const { home: news } = useRepositories();
  const [newest, reload] = useLoad(() => standOf(id), 'We could not load this repository.');
  const load = useKept(newest);
  useReturn(reload);
  if (load.status === 'loading') return <Skeleton label="Loading overview…" />;
  if (load.status === 'error') return <LoadError message={load.message} onRetry={reload} />;

  const { page, last } = load.data;
  const { summary, notes } = page;
  const home: Home | null = news.status === 'ready' ? news.data : null;
  const about: PlaceSummary | undefined = home?.repositories.find((p) => p.id === id);
  const working = (home?.working ?? []).filter((w) => w.repository.id === id);
  const here = notes.filter(isOpen);
  const older = (home?.open.notes ?? []).filter((n) => n.repository.id === id && !here.some((h) => noteRef(h) === noteRef(n)));
  const open = [...here, ...older];
  const decided = notes.filter((n) => n.kind === 'decision' && (n.status === 'decided' || n.status === 'accepted'));
  const cards = open.slice(0, OPEN_SHOWN);
  const recent = notes.filter((n) => !cards.includes(n)).slice(0, RECENT_SHOWN);
  const total = summary.statuses.open ?? open.length;
  const at = `${base}/notes`;
  const to = (n: FeedNote) => `${at}?note=${encodeURIComponent(noteRef(n))}`;

  if (summary.total === 0)
    return (
      <>
        <MissingTeams missing={page.missing} />
        <EmptyState title="No notes here yet" icon={icons.notes}>
          {r.team === 'joined' ? 'What you or a teammate writes in this repository shows up here after the next sync.' : 'Notes that you write with Mental in this repository show up here after the next sync.'}
        </EmptyState>
      </>
    );
  return (
    <>
      <MissingTeams missing={page.missing} />
      <div className="split">
        <div className="split-main">
          {last && <PickUp last={last} to={to(last.line)} />}
          {open.length > 0 && (
            <Block title="Needs an answer" count={total} action={<Link to={`${at}?status=open`}>{total > OPEN_SHOWN ? `See all ${total}` : 'See all'}</Link>}>
              <OpenItems notes={cards} place={false} to={to} />
            </Block>
          )}
          <Block title="What happened" action={<Link to={at}>See all notes</Link>}>
            {recent.length === 0 ? <p className="muted">Nothing else yet.</p> : <Stream notes={recent} place={false} to={to} />}
          </Block>
        </div>
        <div className="split-side">
          <Block title="Notes">
            <Counts kinds={summary.kinds} base={at} />
            {about && <Activity days={about.days} />}
          </Block>
          {working.length > 0 && (
            <Block title="At work now">
              <AtWork working={working} place={false} />
            </Block>
          )}
          {decided.length > 0 && (
            <Block title="Decided" action={<Link to={`${at}?view=board&kind=decision`}>See the board</Link>}>
              <ul className="decided">
                {decided.slice(0, DECISIONS_SHOWN).map((n) => (
                  <li key={noteRef(n)}>
                    <Link to={to(n)}>
                      <span>{noteTitle(n)}</span>
                      <Byline note={n} place={false} style="ago" />
                    </Link>
                  </li>
                ))}
              </ul>
            </Block>
          )}
          {summary.tags.length > 0 && (
            <Block title="Tags">
              <div className="tags">
                {summary.tags.map((t) => (
                  <Link key={t.tag} to={`${at}?tag=${encodeURIComponent(t.tag)}`} className="tag">
                    {icons.tag}
                    {t.tag}
                    <span className="toggle-count">{t.count}</span>
                  </Link>
                ))}
              </div>
            </Block>
          )}
        </div>
      </div>
    </>
  );
}
