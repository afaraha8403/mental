import { useId, type ReactNode } from 'react';
import { api, type FeedNote, type Home } from '../api';
import { emoji } from '../emoji';
import { useLoad, formatAgo } from '../hooks';
import { icons } from '../icons';
import { byDay, Byline, KindCounts, KindIcon, noteRef, noteTitle, shortName, StatusBadge, Via } from '../notes';
import { Avatar, AvatarStack, personName, RepoPicture } from '../people';
import { useRepositories } from '../repositories';
import { Link } from '../router';
import { Badge, EmptyState, LoadError, PageHeader, Skeleton } from '../ui';
import { newThisWeek, Week } from '../week';
import { GetStarted } from './GetStarted';
import { MissingTeams } from './NoteBrowser';

const OPEN_SHOWN = 5;
const RECENT_SHOWN = 12;
const PLACES_SHOWN = 6;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const readAt = (n: FeedNote) => `/notes?note=${encodeURIComponent(noteRef(n))}`;

function Line({ note: n, style }: { note: FeedNote; style: 'clock' | 'ago' }) {
  return (
    <li>
      <Link to={readAt(n)} className="note-row">
        <KindIcon kind={n.kind} label />
        <span className="note-main">
          <span className="note-title">{noteTitle(n)}</span>
          <span className="note-foot">
            <Byline note={n} place style={style} />
            {style === 'clock' && <StatusBadge note={n} />}
          </span>
        </span>
      </Link>
    </li>
  );
}

/** A part of the page under a line, without a frame. */
function Block({ title, icon, action, children }: { title: string; icon: ReactNode; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="block" aria-labelledby={id}>
      <div className="block-head">
        <h2 id={id}>
          {icon}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Working({ working }: { working: Home['working'] }) {
  if (working.length === 0) return null;
  return (
    <Block title="Your team works on" icon={emoji.team}>
      <ul className="working">
        {working.map((w) => (
          <li key={`${w.repository.id} ${w.person.id}`} className="work-card">
            <Avatar src={w.person.avatar} name={w.person.name} size={40} />
            <div>
              <p className="work-who">
                <strong>{personName(w.person)}</strong> <time dateTime={new Date(w.at).toISOString()}>{formatAgo(w.at)}</time>
              </p>
              <p className="work-text">{w.text ?? 'Has not said what they work on'}</p>
              <p className="work-where">
                <Link to={`/repositories/${w.repository.id}`}>{shortName(w.repository.name)}</Link>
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
    </Block>
  );
}

function Places({ repositories }: { repositories: Home['repositories'] }) {
  const shown = [...repositories].sort((a, b) => (b.last_at ?? 0) - (a.last_at ?? 0)).slice(0, PLACES_SHOWN);
  return (
    <Block title="Repositories" icon={emoji.repository} action={<Link to="/repositories">See all</Link>}>
      <ul className="places">
        {shown.map((r) => {
          const fresh = newThisWeek(r.days);
          return (
            <li key={r.id}>
              <Link to={`/repositories/${r.id}`} className="place">
                <RepoPicture repository={r} size={36} named />
                <span className="place-main">
                  <span className="place-name">{shortName(r.name)}</span>
                  <KindCounts kinds={r.kinds} />
                </span>
                <AvatarStack people={r.people} size={22} />
                {fresh > 0 && <Badge>{fresh} new</Badge>}
              </Link>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}

/** What happened this week, in one sentence. */
function summary(home: Home): string {
  const active = home.repositories.map((r) => newThisWeek(r.days)).filter((n) => n > 0);
  const notes = active.reduce((sum, n) => sum + n, 0);
  const week = notes === 0 ? 'Nothing new in the last 7 days.' : `${count(notes, 'new note', 'new notes')} in ${count(active.length, 'repository', 'repositories')} in the last 7 days.`;
  return home.open.total === 0 ? week : `${week} ${count(home.open.total, 'item is', 'items are')} open.`;
}

function Overview({ home }: { home: Home }) {
  const recent = home.recent.slice(0, RECENT_SHOWN);
  const days: Record<string, number> = {};
  for (const r of home.repositories) for (const [day, n] of Object.entries(r.days)) days[day] = (days[day] ?? 0) + n;
  return (
    <>
      <MissingTeams missing={home.missing} />
      <Working working={home.working} />
      <div className="home-grid">
        <div className="home-main">
          <Block title="What happened" icon={emoji.journal} action={<Link to="/notes">See all notes</Link>}>
            <div className="days">
              {byDay(recent).map((d) => (
                <section key={d.day} aria-label={d.day}>
                  <h3 className="day">{d.day}</h3>
                  <ul className="notes plain">
                    {d.notes.map((n) => (
                      <Line key={noteRef(n)} note={n} style="clock" />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </Block>
        </div>
        <div className="home-side">
          <Block title="Needs an answer" icon={emoji.attention} action={home.open.total > 0 && <Link to="/notes?status=open">{home.open.total > OPEN_SHOWN ? `See all ${home.open.total}` : 'See all'}</Link>}>
            {home.open.notes.length === 0 ? (
              <p className="muted">No decision or attention item is open.</p>
            ) : (
              <ul className="notes plain">
                {home.open.notes.slice(0, OPEN_SHOWN).map((n) => (
                  <Line key={noteRef(n)} note={n} style="ago" />
                ))}
              </ul>
            )}
          </Block>
          <Block title="Notes in the last 7 days" icon={emoji.time}>
            <Week days={days} />
          </Block>
          <Places repositories={home.repositories} />
        </div>
      </div>
    </>
  );
}

/** The start page: the setup until it is done, then what teammates work on, what is open and what happened. */
export function HomePage() {
  const [load, reload] = useLoad(async () => {
    const [home, { devices }] = await Promise.all([api.home(), api.devices()]);
    return { home, computers: devices.filter((d) => d.revoked_at === null).length };
  }, 'We could not load your start page.');
  const { load: list } = useRepositories();
  const synced = list.status === 'ready' ? list.data.repositories.filter((r) => r.project).length : 0;
  const home = load.status === 'ready' ? load.data.home : null;
  const ready = load.status === 'ready' && (list.status !== 'loading' || load.data.home.repositories.length > 0);

  return (
    <div className="page">
      <PageHeader title="Home" description={home && home.repositories.length > 0 ? summary(home) : undefined} />
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status !== 'error' && !ready && <Skeleton label="Loading your start page…" />}
      {ready && load.status === 'ready' && (
        <>
          <GetStarted computers={load.data.computers} synced={Math.max(synced, home!.repositories.length)} />
          {home!.recent.length > 0 || home!.repositories.length > 0 ? (
            <Overview home={home!} />
          ) : (
            load.data.computers > 0 && (
              <EmptyState title="Nothing here yet" icon={emoji.journal}>
                What you and your team write shows up here after the first sync.
              </EmptyState>
            )
          )}
        </>
      )}
    </div>
  );
}
