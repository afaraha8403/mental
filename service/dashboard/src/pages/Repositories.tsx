import { useMemo } from 'react';
import { newThisWeek } from '../activity';
import { api, type PlaceSummary, type Repository, type RepositoryList } from '../api';
import { Block } from '../blocks';
import { formatAgo, formatTime, useAction } from '../hooks';
import { icons } from '../icons';
import { lastUsed, KindCounts, KindIcon, noteDay, noteTitle } from '../notes';
import { AvatarStack, personName, RepoPicture } from '../people';
import { isSynced, placeId, repositoryPath, shortName } from '../places';
import { useRepositories } from '../repositories';
import { Link, useQuery } from '../router';
import { Badge, EmptyState, LoadError, Notice, PageHeader, Skeleton } from '../ui';
import { githubStartUrl } from './Auth';

/** What stands between Mental and a current list, with the way out. With `owner`, only what concerns that owner. */
export function ListProblems({ list, returnTo, owner }: { list: RepositoryList; returnTo: string; owner?: string }) {
  const problems = list.problems.filter((p) => owner === undefined || p.owner.toLowerCase() === owner.toLowerCase());
  const known = list.checked_at === null ? '' : ` You see what Mental knew on ${formatTime(list.checked_at)}.`;
  return (
    <>
      {list.status === 'sign_in_again' && (
        <Notice>
          Your GitHub sign-in ended.{known} Until you sign in again, team sync and repositories that a repository plan pays for can stop. A personal plan keeps syncing your own notes. <a href={githubStartUrl(returnTo)}>Sign in with GitHub again</a>
        </Notice>
      )}
      {list.status === 'unavailable' && <Notice>GitHub did not answer.{known} Try Refresh in a minute.</Notice>}
      {problems.map((p) => (
        <Notice key={`${p.reason} ${p.owner}`}>
          {p.reason === 'suspended' ? (
            <>
              The Mental app is suspended for <strong>{p.owner}</strong>. Someone who manages the app there can unsuspend it in the GitHub settings.
            </>
          ) : (
            <>
              <strong>{p.owner}</strong> asks for a new single sign-on session before GitHub shows its repositories.{' '}
              {p.url && <a href={p.url}>Sign in to {p.owner} on GitHub</a>}
            </>
          )}
        </Notice>
      ))}
    </>
  );
}

/**
 * GitHub gives the same answer for a repository without the app and for one that the person cannot open. Someone
 * who was in its team sync had both, and Mental hears when the app goes, so then it is their access that is gone.
 */
export const lostAccess = (r: Repository) => r.app === 'not_installed' && !!r.take_back && !r.frozen;

/** Labels for everything about a repository that is not as usual. */
export function RepositoryBadges({ repository: r }: { repository: Repository }) {
  return (
    <>
      {r.frozen && (
        <Badge tone="warn" icon={icons.users}>
          Team sync stopped
        </Badge>
      )}
      {!r.frozen && r.team === 'joined' && (
        <Badge tone="ok" icon={icons.users}>
          Team sync
        </Badge>
      )}
      {!r.frozen && r.team === 'on' && <Badge icon={icons.users}>Team sync: not joined</Badge>}
      {r.archived && <Badge icon={icons.archive}>Archived</Badge>}
      {r.app === 'suspended' && <Badge tone="warn">App suspended</Badge>}
      {lostAccess(r) ? <Badge tone="warn">No access on GitHub</Badge> : r.app === 'not_installed' && <Badge>App not installed</Badge>}
    </>
  );
}

const SHOW = [
  { id: '', label: 'All', has: () => true },
  { id: 'synced', label: 'Synced', has: isSynced },
  { id: 'team', label: 'Team sync', has: (r: Repository) => r.team !== null },
  { id: 'rest', label: 'Not synced', has: (r: Repository) => !isSynced(r) },
];

/** The owner in a lighter colour, because the part after it tells repositories apart. */
export function RepositoryName({ name }: { name: string }) {
  const cut = name.lastIndexOf('/') + 1;
  return (
    <>
      {cut > 0 && <span className="owner">{name.slice(0, cut)}</span>}
      {name.slice(cut)}
    </>
  );
}

const owner = (name: string) => name.slice(0, Math.max(0, name.lastIndexOf('/')));

/** A repository that the person syncs: its picture, who is in it, the newest note and what waits. */
function RepositoryCard({ repository: r, about }: { repository: Repository; about?: PlaceSummary }) {
  const fresh = about ? newThisWeek(about.days) : 0;
  const latest = about?.latest;
  return (
    <li>
      <Link to={repositoryPath(r)} className="repo-card">
        <span className="repo-card-head">
          <RepoPicture repository={r} size={48} named />
          <span className="repo-card-name">
            <span className="owner">{owner(r.name) && `${owner(r.name)}/`}</span>
            <strong>{shortName(r.name)}</strong>
          </span>
          {about && <AvatarStack people={about.people} size={26} />}
        </span>
        {latest ? (
          <span className="repo-card-latest">
            <KindIcon kind={latest.kind} />
            <span>
              <span className="repo-card-title">{noteTitle(latest)}</span>
              <span className="repo-card-by">
                {personName(latest.author)}, {formatAgo(noteDay(latest))}
              </span>
            </span>
          </span>
        ) : (
          <span className="repo-card-latest muted">{r.project ? 'Your notes' : 'No notes yet'}</span>
        )}
        <span className="row-badges">
          {about && about.open > 0 && <span className="badge warn">{about.open} open</span>}
          <RepositoryBadges repository={r} />
        </span>
        <span className="repo-card-foot">
          {about && about.total > 0 && <KindCounts kinds={about.kinds} />}
          {fresh > 0 && <span className="fresh">{fresh} new this week</span>}
        </span>
      </Link>
    </li>
  );
}

function RepositoryRow({ repository: r }: { repository: Repository }) {
  return (
    <li>
      <Link to={repositoryPath(r)} className="repo-row">
        <RepoPicture repository={r} size={32} named />
        <span className="repo-row-name">
          <RepositoryName name={r.name} />
        </span>
        <span className="row-badges">
          <RepositoryBadges repository={r} />
        </span>
        <span className="go">{icons.chevronRight}</span>
      </Link>
    </li>
  );
}

function List({ repositories, about }: { repositories: Repository[]; about: Map<string, PlaceSummary> }) {
  const [params, set] = useQuery();
  const text = params.get('q') ?? '';
  const show = SHOW.find((s) => s.id === (params.get('show') ?? '')) ?? SHOW[0]!;
  const wanted = text.trim().toLowerCase();
  const last = (r: Repository) => lastUsed(about.get(placeId(r)));
  const found = repositories.filter((r) => r.name.toLowerCase().includes(wanted) && show.has(r)).sort((a, b) => last(b) - last(a) || a.name.localeCompare(b.name));
  const synced = found.filter(isSynced);
  const rest = found.filter((r) => !isSynced(r));
  return (
    <>
      <div className="toolbar-row">
        <div className="search">
          {icons.search}
          <input type="search" aria-label="Find a repository" placeholder="Find a repository" value={text} onChange={(e) => set({ q: e.target.value }, { replace: true })} autoComplete="off" spellCheck={false} />
        </div>
        <div className="segment" role="group" aria-label="Show">
          {SHOW.map((s) => (
            <button key={s.id} type="button" aria-pressed={show === s} onClick={() => set({ show: s.id }, { replace: true })}>
              {s.label} <span className="toggle-count">{repositories.filter(s.has).length}</span>
            </button>
          ))}
        </div>
      </div>
      {found.length === 0 && <p role="status">No repository matches.</p>}
      {synced.length > 0 && (
        <Block title="Synced">
          <ul className="repo-cards" aria-label="Synced">
            {synced.map((r) => (
              <RepositoryCard key={placeId(r)} repository={r} about={about.get(placeId(r))} />
            ))}
          </ul>
        </Block>
      )}
      {rest.length > 0 && (
        <Block title="Not synced yet">
          <p className="muted">
            Run <code>mental sync</code> in one of them to see its notes here.
          </p>
          <ul className="repo-rows" aria-label="Not synced yet">
            {rest.map((r) => (
              <RepositoryRow key={placeId(r)} repository={r} />
            ))}
          </ul>
        </Block>
      )}
    </>
  );
}

/** What the person did on GitHub's install page, from the address GitHub sends them back to. */
function Returned({ action }: { action: string | null }) {
  if (action === 'request')
    return <Notice>GitHub asked an owner of the organization to approve the Mental app. Its repositories appear here after that. Your own notes do not need it.</Notice>;
  if (action === 'install' || action === 'update') return <Notice tone="success">The list below is what you chose on GitHub.</Notice>;
  return null;
}

/** Every repository with the Mental app, and every project the person syncs. */
export function RepositoriesPage() {
  const [params] = useQuery();
  // The counts and pictures from Home are extra: the list is complete without them.
  const { load, reload, refresh, home } = useRepositories();
  const about = useMemo(() => new Map(home.status === 'ready' ? home.data.repositories.map((r) => [r.id, r]) : []), [home]);
  const asking = useAction();
  const list = load.status === 'ready' ? load.data : null;

  return (
    <div className="page">
      <PageHeader
        title="Repositories"
        actions={
          <>
            <button type="button" className="btn secondary compact" disabled={asking.busy || !list} onClick={() => void asking.run(refresh, 'We could not refresh the list. Try again.')}>
              {icons.refresh}
              <span>{asking.busy ? 'Refreshing…' : 'Refresh'}</span>
            </button>
            <a className="btn compact" href={api.installUrl()}>
              {icons.plus}
              <span>Add repositories</span>
            </a>
          </>
        }
      />
      <div className="body">
      {asking.error && (
        <p role="alert" className="error">
          {asking.error}
        </p>
      )}
      {load.status === 'loading' && <Skeleton label="Loading repositories…" />}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {list && (
        <>
          {list.status === 'current' && <Returned action={params.get('setup_action')} />}
          <ListProblems list={list} returnTo="/repositories" />
          {list.truncated && <Notice>You have more repositories than this list can hold. A repository you sync is always here.</Notice>}
          {list.repositories.length === 0 ? (
            <EmptyState title="No repositories yet" icon={icons.folder}>
              Add repositories opens GitHub, where you choose the ones you want to see here. The ones you sync show up on their own. Mental never reads your code.
            </EmptyState>
          ) : (
            <List repositories={list.repositories} about={about} />
          )}
          <p className="muted aside">Your own notes sync without the Mental GitHub app. A team needs it. Add repositories opens GitHub, where you choose which ones have the app.</p>
        </>
      )}
      </div>
    </div>
  );
}
