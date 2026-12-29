import { useState } from 'react';
import { api, type Repository, type RepositoryList } from '../api';
import { formatTime, useAction, useLoad } from '../hooks';
import { Link, useRouter } from '../router';
import { Badge, EmptyState, LoadError, Notice, PageHeader } from '../ui';
import { githubStartUrl } from './Auth';
import { GetStarted } from './GetStarted';

/** From this many repositories on, the list has a filter field. */
const FILTER_FROM = 10;

/** The page of a repository. An own project keeps its address when the repository leaves the list. */
export const repositoryPath = (r: Repository) => `/repositories/${r.project?.id ?? r.id}`;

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
      {r.frozen && <Badge tone="warn">Team sync stopped</Badge>}
      {!r.frozen && r.team === 'joined' && <Badge tone="ok">Team sync</Badge>}
      {!r.frozen && r.team === 'on' && <Badge>Team sync: not joined</Badge>}
      {r.archived && <Badge>Archived</Badge>}
      {r.app === 'suspended' && <Badge tone="warn">App suspended</Badge>}
      {lostAccess(r) ? <Badge tone="warn">No access on GitHub</Badge> : r.app === 'not_installed' && <Badge>App not installed</Badge>}
    </>
  );
}

function RepositoryRow({ repository: r }: { repository: Repository }) {
  return (
    <li className="row-whole">
      <Link to={repositoryPath(r)} className="row-link">
        <span className="row-main">
          <span className="row-title">{r.name}</span>
          <span className="row-sub">{r.project ? 'Your notes' : 'No notes yet'}</span>
        </span>
        <span className="row-badges">
          <RepositoryBadges repository={r} />
        </span>
      </Link>
    </li>
  );
}

function List({ repositories }: { repositories: Repository[] }) {
  const [filter, setFilter] = useState('');
  const wanted = filter.trim().toLowerCase();
  const shown = repositories.filter((r) => r.name.toLowerCase().includes(wanted)).sort((a, b) => Number(b.project !== null) - Number(a.project !== null));
  return (
    <div className="stack">
      {(repositories.length >= FILTER_FROM || filter) && (
        <div className="field inline">
          <label htmlFor="repository-filter">Filter</label>
          <input id="repository-filter" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />
        </div>
      )}
      {shown.length === 0 ? (
        <p role="status">No repository matches.</p>
      ) : (
        <ul className="rows" aria-label="Repositories">
          {shown.map((r) => (
            <RepositoryRow key={r.id ?? r.project!.id} repository={r} />
          ))}
        </ul>
      )}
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

/** The start page: every repository with the Mental app, and every project the person syncs. */
export function RepositoriesPage() {
  const { search } = useRouter();
  const action = new URLSearchParams(search).get('setup_action');
  const [load, reload] = useLoad(async () => {
    // Back from GitHub, the stored list is out of date, and GitHub's own message can be later than the person.
    const [list, { devices }] = await Promise.all([action ? api.refreshRepositories() : api.repositories(), api.devices()]);
    return { list, computers: devices.filter((d) => d.revoked_at === null).length };
  }, 'We could not load your repositories.');
  const [fresh, setFresh] = useState<RepositoryList | null>(null);
  const refresh = useAction();
  const list = fresh ?? (load.status === 'ready' ? load.data.list : null);

  return (
    <div className="page">
      <PageHeader
        title="Repositories"
        description="Everything you sync, and the repositories with the Mental GitHub app. Your own notes sync without the app. A team needs it: Add repositories opens GitHub, where you choose the repositories."
        actions={
          <>
            <button
              type="button"
              className="btn secondary"
              disabled={refresh.busy || !list}
              onClick={() => void refresh.run(async () => setFresh(await api.refreshRepositories()), 'We could not refresh the list. Try again.')}
            >
              {refresh.busy ? 'Refreshing…' : 'Refresh'}
            </button>
            <a className="btn" href={api.installUrl()}>
              Add repositories
            </a>
          </>
        }
      />
      {refresh.error && (
        <p role="alert" className="error">
          {refresh.error}
        </p>
      )}
      {load.status === 'loading' && <p role="status">Loading repositories…</p>}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' && list && (
        <>
          {list.status === 'current' && <Returned action={action} />}
          <ListProblems list={list} returnTo="/" />
          {list.truncated && <Notice>You have more repositories than this list can hold. A repository you sync is always here.</Notice>}
          <GetStarted computers={load.data.computers} synced={list.repositories.filter((r) => r.project).length} />
          {list.repositories.length === 0 ? (
            <EmptyState title="No repositories yet">
              Choose the ones you want to see here with Add repositories. The ones you sync show up on their own. Mental never reads your code.
            </EmptyState>
          ) : (
            <List repositories={list.repositories} />
          )}
        </>
      )}
    </div>
  );
}
