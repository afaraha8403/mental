import { useMemo, type ReactNode } from 'react';
import { api, type PlaceSummary, type Repository, type RepositoryList } from '../api';
import { formatAgo, formatTime, useAction, useLoad } from '../hooks';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { KindCounts, KindIcon, noteTitle } from '../notes';
import { AvatarStack, personName, RepoPicture } from '../people';
import { useRepositories } from '../repositories';
import { Link, useQuery } from '../router';
import { Badge, EmptyState, LoadError, Notice, PageHeader, Skeleton } from '../ui';
import { newThisWeek } from '../week';
import { githubStartUrl } from './Auth';

/** The id of a repository in addresses and in lists of notes. */
export const placeId = (r: Repository) => r.project?.id ?? r.id!;

/** The page of a repository. An own project keeps its address when the repository leaves the list. */
export const repositoryPath = (r: Repository) => `/repositories/${placeId(r)}`;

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

const isSynced = (r: Repository) => r.project !== null || r.team === 'joined';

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

function RepositoryRow({ repository: r, about }: { repository: Repository; about?: PlaceSummary }) {
  const fresh = about ? newThisWeek(about.days) : 0;
  const latest = about?.latest;
  return (
    <li>
      <Link to={repositoryPath(r)} className="repo-row">
        <RepoPicture repository={r} size={44} named />
        <span className="row-main">
          <span className="row-title">
            <RepositoryName name={r.name} />
          </span>
          {about && about.total > 0 ? (
            <span className="repo-facts">
              <KindCounts kinds={about.kinds} />
              {fresh > 0 && <span>{fresh} new this week</span>}
              {about.open > 0 && <span>{about.open} open</span>}
              {about.last_at && <span>synced {formatAgo(about.last_at)}</span>}
            </span>
          ) : (
            <span className="row-sub">{r.project ? 'Your notes' : 'No notes yet'}</span>
          )}
          {latest && (
            <span className="repo-latest">
              <KindIcon kind={latest.kind} />
              <span>
                {personName(latest.author)}: {noteTitle(latest)}
              </span>
            </span>
          )}
        </span>
        <span className="row-badges">
          <RepositoryBadges repository={r} />
        </span>
        {about && <AvatarStack people={about.people} size={28} />}
        <span className="go">{icons.chevronRight}</span>
      </Link>
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="group-title">{title}</h2>
      {children}
    </section>
  );
}

function List({ repositories, about }: { repositories: Repository[]; about: Map<string, PlaceSummary> }) {
  const [params, set] = useQuery();
  const text = params.get('q') ?? '';
  const show = SHOW.find((s) => s.id === (params.get('show') ?? '')) ?? SHOW[0]!;
  const wanted = text.trim().toLowerCase();
  const last = (r: Repository) => about.get(placeId(r))?.last_at ?? 0;
  const found = repositories.filter((r) => r.name.toLowerCase().includes(wanted) && show.has(r)).sort((a, b) => last(b) - last(a) || a.name.localeCompare(b.name));
  const groups = [
    { title: 'Synced', rows: found.filter(isSynced) },
    { title: 'Not synced yet', rows: found.filter((r) => !isSynced(r)) },
  ].filter((g) => g.rows.length > 0);
  return (
    <div className="stack">
      <div className="filters-row">
        <div className="search">
          {icons.search}
          <input type="search" aria-label="Find a repository" placeholder="Find a repository" value={text} onChange={(e) => set({ q: e.target.value }, { replace: true })} autoComplete="off" spellCheck={false} />
        </div>
        <div className="segment" role="group" aria-label="Show">
          {SHOW.map((s) => (
            <button key={s.id} type="button" aria-pressed={show === s} onClick={() => set({ show: s.id }, { replace: true })}>
              {s.label} <span className="chip-count">{repositories.filter(s.has).length}</span>
            </button>
          ))}
        </div>
      </div>
      {groups.length === 0 && <p role="status">No repository matches.</p>}
      {groups.map((g) => (
        <Group key={g.title} title={g.title}>
          <ul className="repos" aria-label={g.title}>
            {g.rows.map((r) => (
              <RepositoryRow key={placeId(r)} repository={r} about={about.get(placeId(r))} />
            ))}
          </ul>
        </Group>
      ))}
    </div>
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
  const { load, reload, refresh } = useRepositories();
  // The counts and pictures are extra: the list is complete without them.
  const [home] = useLoad(api.home, '');
  const about = useMemo(() => new Map(home.status === 'ready' ? home.data.repositories.map((r) => [r.id, r]) : []), [home]);
  const asking = useAction();
  const list = load.status === 'ready' ? load.data : null;

  return (
    <div className="page">
      <PageHeader
        title="Repositories"
        description="What you sync, and the repositories with the Mental GitHub app. Your own notes sync without the app. A team needs it."
        actions={
          <>
            <button type="button" className="btn secondary" disabled={asking.busy || !list} onClick={() => void asking.run(refresh, 'We could not refresh the list. Try again.')}>
              {icons.refresh}
              {asking.busy ? 'Refreshing…' : 'Refresh'}
            </button>
            <a className="btn" href={api.installUrl()}>
              {icons.plus}
              Add repositories
            </a>
          </>
        }
      />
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
            <EmptyState title="No repositories yet" icon={emoji.repository}>
              Add repositories opens GitHub, where you choose the ones you want to see here. The ones you sync show up on their own. Mental never reads your code.
            </EmptyState>
          ) : (
            <List repositories={list.repositories} about={about} />
          )}
        </>
      )}
    </div>
  );
}
