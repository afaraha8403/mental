import { useMemo, type ReactNode } from 'react';
import { Activity, addDays, newThisWeek } from '../activity';
import { api, type FeedNote, type Home } from '../api';
import { AtWork, Block, OpenItems, Stream } from '../blocks';
import { formatAgo, useLoad } from '../hooks';
import { icons } from '../icons';
import { lastUsed, KindCounts, noteRef } from '../notes';
import { AvatarStack, RepoPicture } from '../people';
import { shortName } from '../places';
import { useRepositories } from '../repositories';
import { Link } from '../router';
import { EmptyState, LoadError, PageHeader, Skeleton } from '../ui';
import { GetStarted } from './GetStarted';
import { MissingTeams } from './NoteBrowser';

const OPEN_SHOWN = 6;
const RECENT_SHOWN = 20;
/** Most recent notes in one answer of the server. */
const RECENT_SENT = 30;
const PLACES_SHOWN = 6;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const todayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

const VISIT = 'mental-last-visit';
/** A return within this time is the same visit, so what was new stays marked. */
const VISIT_MS = 30 * 60_000;

/** When the visit before this one ended, on this browser. Null on the first one, or when the browser stores nothing. */
function lastVisit(now = Date.now()): number | null {
  try {
    const { before = null, seen = null } = JSON.parse(localStorage.getItem(VISIT) ?? '{}') as { before?: number | null; seen?: number | null };
    const next = seen !== null && now - seen > VISIT_MS ? seen : before;
    localStorage.setItem(VISIT, JSON.stringify({ before: next, seen: now }));
    return next;
  } catch {
    return null;
  }
}

/** The state of everything in a few short sentences, what is new for the person first. Each figure goes to what it counts. */
function Briefing({ home, unseen, more }: { home: Home; unseen: number; more: boolean }) {
  const active = home.repositories.map((r) => newThisWeek(r.days)).filter((n) => n > 0);
  const notes = active.reduce((sum, n) => sum + n, 0);
  const people = new Set(home.working.map((w) => w.person.id)).size;
  const parts: ReactNode[] = [];
  if (unseen > 0)
    parts.push(
      <>
        <Link to="/notes">{`${unseen}${more ? '+' : ''} ${unseen === 1 ? 'new note' : 'new notes'}`}</Link> from your team since your last visit.
      </>,
    );
  if (home.open.total > 0)
    parts.push(
      <>
        <Link to="/notes?status=open">{count(home.open.total, 'item needs', 'items need')}</Link> an answer.
      </>,
    );
  if (people > 0) parts.push(<>{count(people, 'teammate is', 'teammates are')} at work.</>);
  if (unseen === 0)
    parts.push(
      notes === 0 ? (
        <>Nothing new in the last 7 days.</>
      ) : (
        <>
          <Link to="/notes">{count(notes, 'new note', 'new notes')}</Link> this week in {count(active.length, 'repository', 'repositories')}.
        </>
      ),
    );
  return (
    <div className="briefing">
      <p className="overline">{todayFmt.format(Date.now())}</p>
      <p className="briefing-text">
        {parts.map((p, i) => (
          <span key={i}>{p} </span>
        ))}
      </p>
    </div>
  );
}

function Places({ repositories }: { repositories: Home['repositories'] }) {
  const shown = [...repositories].sort((a, b) => lastUsed(b) - lastUsed(a)).slice(0, PLACES_SHOWN);
  return (
    <Block title="Repositories" className="home-places" action={<Link to="/repositories">See all</Link>}>
      <ul className="mini-places">
        {shown.map((r) => (
          <li key={r.id}>
            <Link to={`/repositories/${r.id}`}>
              <RepoPicture repository={r} size={36} named />
              <span className="mini-main">
                <span className="mini-name">{shortName(r.name)}</span>
                <span className="mini-sub">{lastUsed(r) ? formatAgo(lastUsed(r)) : 'Nothing synced yet'}</span>
              </span>
              <AvatarStack people={r.people} size={22} />
              <KindCounts kinds={r.kinds} total />
            </Link>
          </li>
        ))}
      </ul>
    </Block>
  );
}

function Overview({ home }: { home: Home }) {
  const before = useMemo(lastVisit, []);
  const isNew = (n: FeedNote) => before !== null && n.written_at > before && !n.author.me;
  // The server sends only the newest ones. When the person has seen none of them, there can be more.
  const more = home.recent.length >= RECENT_SENT && home.recent.every((n) => before !== null && n.written_at > before);
  const open = home.open.notes.slice(0, OPEN_SHOWN);
  const cards = new Set(open.map(noteRef));
  const recent = home.recent.filter((n) => !cards.has(noteRef(n))).slice(0, RECENT_SHOWN);
  return (
    <>
      <Briefing home={home} unseen={home.recent.filter(isNew).length} more={more} />
      <MissingTeams missing={home.missing} />
      {open.length > 0 && (
        <Block title="Needs an answer" count={home.open.total} action={<Link to="/notes?status=open">{home.open.total > OPEN_SHOWN ? `See all ${home.open.total}` : 'See all'}</Link>}>
          <OpenItems notes={open} place />
        </Block>
      )}
      <div className="split">
        <Block title="What happened" action={<Link to="/notes">See all notes</Link>}>
          {recent.length === 0 ? <p className="muted">{cards.size > 0 ? 'Nothing else yet.' : 'No note has reached Mental Pro yet.'}</p> : <Stream notes={recent} place isNew={isNew} />}
        </Block>
        <div className="split-side">
          {home.working.length > 0 && (
            <Block title="At work now">
              <AtWork working={home.working} place />
            </Block>
          )}
          <Block title="Activity" className="home-activity">
            <Activity days={addDays(home.repositories.map((r) => r.days))} />
          </Block>
          <Places repositories={home.repositories} />
        </div>
      </div>
    </>
  );
}

/** The start page: the setup until it is done, then what waits for the person, who works on what and what happened. */
export function HomePage() {
  const [devices, reloadDevices] = useLoad(async () => (await api.devices()).devices.filter((d) => d.revoked_at === null).length, 'We could not load your start page.');
  const { load: list, home: news, reloadHome } = useRepositories();
  const synced = list.status === 'ready' ? list.data.repositories.filter((r) => r.project).length : 0;
  const home = news.status === 'ready' ? news.data : null;
  const failed = news.status === 'error' ? news : devices.status === 'error' ? devices : null;
  const ready = home !== null && (home.repositories.length > 0 || (devices.status === 'ready' && list.status !== 'loading'));

  return (
    <div className="page">
      <PageHeader title="Home" />
      <div className="body home">
        {failed && !ready && (
          <LoadError
            message={failed.message}
            onRetry={() => {
              reloadHome();
              reloadDevices();
            }}
          />
        )}
        {!failed && !ready && <Skeleton label="Loading your start page…" />}
        {ready && (
          <>
            {devices.status === 'ready' && <GetStarted computers={devices.data} synced={Math.max(synced, home.repositories.length)} />}
            {home.recent.length > 0 || home.repositories.length > 0 ? (
              <Overview home={home} />
            ) : (
              devices.status === 'ready' &&
              devices.data > 0 && (
                <EmptyState title="Nothing here yet" icon={icons.notes}>
                  What you and your team write shows up here after the first sync.
                </EmptyState>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}
