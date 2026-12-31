import { useState, type ReactNode } from 'react';
import { api, ApiError, type Me, type Repository, type RepositoryList } from '../api';
import { formatDate, useAction, useLoad } from '../hooks';
import { hostOf, icons } from '../icons';
import { RepoPicture } from '../people';
import { isSynced, placeId, shareId } from '../places';
import { useRepositories } from '../repositories';
import { Link, Redirect, useRouter } from '../router';
import { CopyBlock, EmptyState, LoadError, Notice, PageHeader, Section, Skeleton } from '../ui';
import { proMessage, RequestAccess, Tabs } from '../widgets';
import { DeleteProject } from './DeleteProject';
import { NoteBrowser } from './NoteBrowser';
import { ListProblems, lostAccess, RepositoryBadges } from './Repositories';
import { RepositoryOverview } from './RepositoryOverview';
import { TeamTab } from './RepositoryTeam';

/** The tabs of the repository page, with the last part of the address of each. */
export const REPOSITORY_TABS = [
  { id: 'overview', label: 'Overview', path: '', icon: icons.overview },
  { id: 'notes', label: 'Notes', path: 'notes', icon: icons.notes },
  { id: 'team', label: 'Team', path: 'team', icon: icons.users },
  { id: 'plan', label: 'Plan', path: 'plan', icon: icons.plan },
  { id: 'settings', label: 'Settings', path: 'settings', icon: icons.settings },
] as const;

type TabId = (typeof REPOSITORY_TABS)[number]['id'];

const FROZEN: Record<NonNullable<Repository['frozen']>, string> = {
  new_owner: 'This repository has a new owner, so team sync stopped.',
  app_removed: 'The Mental app was removed from this repository, so team sync stopped.',
  deleted: 'This repository was deleted on GitHub, so team sync stopped.',
};

const RIGHTS: Record<NonNullable<Repository['permission']>, string> = { read: 'Read', push: 'Write', admin: 'Admin' };

/** How to get the notes of a repository here, for someone who has none. */
function FirstSync() {
  return (
    <Section title="No notes yet" icon={icons.terminal} description="Run this in the repository on your computer. Your notes then show up here and on your other computers.">
      <CopyBlock text="mental sync" label="Copy sync command" />
    </Section>
  );
}

/** Who follows a link from a teammate must not take the own notes, or none, for the ones of the teammate. */
function JoinTeam({ repository: r }: { repository: Repository }) {
  return (
    <Notice>
      Team sync is on for this repository. Until you join, you do not see what your teammates share. <Link to={`/repositories/${r.id}/team`}>Join on the Team tab</Link>
    </Notice>
  );
}

/** The own notes, with those of the team for someone in the team sync. */
function NotesTab({ repository: r }: { repository: Repository }) {
  return (
    <NoteBrowser
      place={placeId(r)}
      notice={r.team === 'on' && <JoinTeam repository={r} />}
      empty={
        <EmptyState title="No notes here yet" icon={icons.notes}>
          {r.team === 'joined' ? 'What you or a teammate writes in this repository shows up here after the next sync.' : 'Notes that you write with Mental in this repository show up here after the next sync.'}
        </EmptyState>
      }
    />
  );
}

/** The plan of the repository. `unconfirmed`: nobody can say now that the person can push, so it may have one. Null when it can have none. */
const repositoryPlan = async (r: Repository) => {
  if (r.id === null) return null;
  if (r.permission !== 'push' && r.permission !== 'admin') return 'unconfirmed' as const;
  try {
    return (await api.teamSync(r.id)).plan;
  } catch (e) {
    if (e instanceof ApiError && e.code.startsWith('team_')) return 'unconfirmed' as const;
    throw e;
  }
};

function PlanTab({ repository, me }: { repository: Repository; me: Me }) {
  const [load, reload] = useLoad(() => repositoryPlan(repository), 'We could not load the plan of this repository.');
  const unconfirmed = load.status === 'ready' && load.data === 'unconfirmed';
  const plan = load.status === 'ready' && load.data !== 'unconfirmed' ? load.data : null;
  return (
    <div className="stack">
      <Section title="This repository" icon={icons.folder}>
        {load.status === 'loading' ? (
          <Skeleton label="Loading plan…" rows={1} />
        ) : load.status === 'error' ? (
          <LoadError message={load.message} onRetry={reload} />
        ) : unconfirmed ? (
          <p>A plan of a repository covers the people who can push to it. GitHub does not confirm now that you can, so we cannot say more about it here.</p>
        ) : plan?.active ? (
          <p>This repository has a plan. It pays for its team sync, and for the sync of this repository of everyone who can push to it.</p>
        ) : plan?.grace_until ? (
          <p>The plan of this repository ended. It is read-only until {formatDate(plan.grace_until)}.</p>
        ) : (
          <p>This repository has no plan of its own. Your own sync here uses your plan. Team sync needs a plan for the repository.</p>
        )}
      </Section>
      <Section title="Your account" icon={icons.user}>
        <p>{proMessage(me.pro)}</p>
        {me.pro.state !== 'active' && load.status !== 'loading' && !plan?.active && <RequestAccess request={me.access_request} />}
      </Section>
    </div>
  );
}

/** `onChecked` asks GitHub: someone else can have installed the app since the stored list. */
function AppState({ repository: r, onChecked }: { repository: Repository; onChecked: () => Promise<void> }) {
  const [checked, setChecked] = useState(false);
  const { busy, error, run } = useAction();
  const lost = lostAccess(r);
  if (r.app === 'installed') return <p>The Mental app is installed on this repository.</p>;
  if (r.app === 'suspended') return <p>The Mental app is suspended for this repository. Someone who manages the app can unsuspend it in the GitHub settings.</p>;
  return (
    <>
      {lost ? (
        <p>You cannot push to {r.name} on GitHub now. Ask its owner to let you in again, then check again here. If you can still push to it, the Mental app is gone from the repository. Your own notes are not affected.</p>
      ) : (
        <>
          <p>The Mental app is not installed on this repository, or you have no access to it on GitHub. Your own notes sync without the app. Sharing notes with a team needs it.</p>
          <p>
            GitHub can suggest <strong>All repositories</strong>. To add only this one, choose <strong>Only select repositories</strong> there and pick {r.name}.
          </p>
        </>
      )}
      <div className="actions">
        {!lost && (
          <a className="btn" href={api.installUrl(r.project?.id)}>
            {icons.github}
            Install the app on GitHub
          </a>
        )}
        <button
          type="button"
          className="btn secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await onChecked();
              setChecked(true);
            }, 'We could not ask GitHub. Try again.')
          }
        >
          {icons.refresh}
          {busy ? 'Checking…' : 'Check again'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : (
        <p role="status">{checked && !busy && (lost ? 'GitHub still says that you cannot push to this repository.' : 'GitHub still does not show the app for this repository. A new installation can take a few seconds.')}</p>
      )}
    </>
  );
}

function SettingsTab({ repository: r, onChecked }: { repository: Repository; onChecked: () => Promise<void> }) {
  return (
    <div className="stack">
      {r.app !== null && (
        <Section title="GitHub" icon={icons.github} description="Mental reads the name of the repository and your access to it. It does not ask GitHub for your code.">
          {r.permission && (
            <dl className="facts compact">
              <dt>Your access</dt>
              <dd>{RIGHTS[r.permission]}</dd>
            </dl>
          )}
          <AppState repository={r} onChecked={onChecked} />
        </Section>
      )}
      {r.project ? (
        <DeleteProject
          project={r.project}
          title="Delete synced notes"
          description={`Deletes your notes of this repository from Mental Pro.${r.app === null ? '' : ' The copies that you share with a team go too, and you leave its team sync.'} The notes on your computers stay. It cannot be undone.`}
          scope="from Mental Pro"
          after="/repositories"
        />
      ) : (
        r.app === null && <p>There is nothing to set here.</p>
      )}
    </div>
  );
}

/** The line of the list that an address names. A repository wins over a second project that was once in its team. */
const listed = (repositories: Repository[], id: string) =>
  repositories.find((r) => r.project?.id === id) ?? repositories.find((r) => r.id === id) ?? repositories.find((r) => r.take_back === id);

/** The address of one tab of a repository. */
function tabAddress(id: string, tab: TabId, search: string) {
  const path = REPOSITORY_TABS.find((t) => t.id === tab)!.path;
  return `/repositories/${encodeURIComponent(id)}${path ? `/${path}` : ''}${search}`;
}

/** An address that no line of the list has: it can still name one, by the project of a teammate or by a repository that left. */
function UnknownRepository({ id, tab, list, path, crumb }: { id: string; tab: TabId; list: RepositoryList; path: string; crumb: ReactNode }) {
  const { search } = useRouter();
  const { refresh } = useRepositories();
  const check = useAction();
  const [open, reload] = useLoad(async () => {
    try {
      return await api.openRepository(id);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null;
      throw e;
    }
  }, 'We could not open this repository.');
  if (open.status === 'loading')
    return (
      <div className="page">
        <PageHeader title="Repository" crumb={crumb} />
        <div className="body">
          <Skeleton label="Loading repository…" />
        </div>
      </div>
    );
  if (open.status === 'error')
    return (
      <div className="page">
        <PageHeader title="Repository" crumb={crumb} />
        <div className="body">
          <LoadError message={open.message} onRetry={reload} />
        </div>
      </div>
    );
  const { repository, project } = open.data ?? { repository: null, project: null };
  const found = (repository ? listed(list.repositories, repository) : undefined) ?? (project ? listed(list.repositories, project) : undefined);
  if (found) return <Redirect to={tabAddress(shareId(found), tab, search)} />;
  return (
    <div className="page">
      <PageHeader title="Repository not in your list" crumb={crumb} />
      <div className="body">
        <ListProblems list={list} returnTo={path} />
        <p>You have no access to it on GitHub, the Mental app is not installed on it, or the address is wrong. Notes that you synced stay in your list.</p>
        <p>Did someone send you this link? Ask them to check that you can reach the repository on GitHub. Then check again.</p>
        <div className="actions">
          <button type="button" className="btn secondary" disabled={check.busy} onClick={() => void check.run(refresh, 'We could not ask GitHub. Try again.')}>
            {icons.refresh}
            {check.busy ? 'Checking…' : 'Check again'}
          </button>
        </div>
        {check.error && (
          <p role="alert" className="error">
            {check.error}
          </p>
        )}
      </div>
    </div>
  );
}

/** One repository: the notes, the team sync, the plan, and settings. `id` is that of the own project or of the repository. */
export function RepositoryPage({ id, tab, me }: { id: string; tab: TabId; me: Me }) {
  const { path, search, navigate } = useRouter();
  const { load, reload, refresh } = useRepositories();
  const crumb = <Link to="/repositories">Repositories</Link>;
  const base = `/repositories/${encodeURIComponent(id)}`;
  const repository = load.status === 'ready' ? listed(load.data.repositories, id) : undefined;

  // The notes had this address before the overview did, and people keep links to a note or a search.
  if (tab === 'overview' && /[?&](?:q|kind|status|tag|by|note)=/.test(search)) return <Redirect to={`${base}/notes${search}`} />;
  if (load.status !== 'ready')
    return (
      <div className="page">
        <PageHeader title="Repository" crumb={crumb} />
        <div className="body">{load.status === 'loading' ? <Skeleton label="Loading repository…" /> : <LoadError message={load.message} onRetry={reload} />}</div>
      </div>
    );
  if (!repository) return <UnknownRepository id={id} tab={tab} list={load.data} path={path} crumb={crumb} />;
  if (shareId(repository) !== id) return <Redirect to={tabAddress(shareId(repository), tab, search)} />;

  const host = hostOf(repository.origin);
  const problems = <ListProblems list={load.data} returnTo={path} owner={repository.name.split('/')[0]} />;
  const notices = (
    <>
      {problems}
      {repository.frozen && <Notice>{FROZEN[repository.frozen]} Your own notes are not affected.</Notice>}
    </>
  );
  const has = isSynced(repository);
  const body = (content: ReactNode, readable = true) => (
    <div className={readable ? 'body readable' : 'body'}>
      {notices}
      {content}
    </div>
  );
  const none = (
    <>
      {repository.team === 'on' && <JoinTeam repository={repository} />}
      <FirstSync />
    </>
  );
  const panel = {
    overview: body(has ? <RepositoryOverview key={placeId(repository)} repository={repository} base={base} /> : none, !has),
    // A link to a note opens it also for a person who has none here: a teammate's, or the reason why not.
    notes: has || new URLSearchParams(search).has('note') ? <NotesTab repository={repository} /> : body(none),
    team: body(<TeamTab key={repository.id} repository={repository} install={<AppState repository={repository} onChecked={refresh} />} onChange={reload} />),
    plan: body(<PlanTab repository={repository} me={me} />),
    settings: body(<SettingsTab repository={repository} onChecked={refresh} />),
  };
  return (
    <div className="page">
      <PageHeader
        title={repository.name}
        crumb={crumb}
        picture={<RepoPicture repository={repository} size={28} />}
        meta={<RepositoryBadges repository={repository} />}
        actions={
          host?.url && (
            <a className="btn secondary compact" href={host.url} target="_blank" rel="noopener noreferrer">
              {host.mark}
              <span>Open on {host.name}</span>
            </a>
          )
        }
      />
      <Tabs
        label="Repository sections"
        tabs={REPOSITORY_TABS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, content: panel[t.id] }))}
        selected={tab}
        onSelect={(next) => navigate(next === 'overview' ? base : `${base}/${next}`)}
      />
    </div>
  );
}
