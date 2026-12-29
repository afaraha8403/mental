import { useState } from 'react';
import { api, ApiError, type Me, type Repository } from '../api';
import { formatDate, useAction, useLoad } from '../hooks';
import { Link, useRouter } from '../router';
import { CopyBlock, LoadError, Notice, PageHeader, Section } from '../ui';
import { proMessage, RequestAccess, Tabs } from '../widgets';
import { DeleteProject } from './DeleteProject';
import { OwnNotes, TeamNotes } from './NoteList';
import { ListProblems, lostAccess, RepositoryBadges } from './Repositories';
import { TeamTab } from './RepositoryTeam';

/** The tabs of the repository page, with the last part of the address of each. */
export const REPOSITORY_TABS = [
  { id: 'notes', label: 'Notes', path: '' },
  { id: 'team', label: 'Team', path: 'team' },
  { id: 'plan', label: 'Plan', path: 'plan' },
  { id: 'settings', label: 'Settings', path: 'settings' },
] as const;

type TabId = (typeof REPOSITORY_TABS)[number]['id'];

const FROZEN: Record<NonNullable<Repository['frozen']>, string> = {
  new_owner: 'This repository has a new owner, so team sync stopped.',
  app_removed: 'The Mental app was removed from this repository, so team sync stopped.',
  deleted: 'This repository was deleted on GitHub, so team sync stopped.',
};

const RIGHTS: Record<NonNullable<Repository['permission']>, string> = { read: 'Read', push: 'Write', admin: 'Admin' };

/** The own notes. Someone in the team sync can switch to those of the team. */
function NotesTab({ repository: r }: { repository: Repository }) {
  const [whose, setWhose] = useState<'me' | 'team'>('me');
  const joined = r.team === 'joined' && !r.frozen;
  const own = r.project ? (
    <OwnNotes project={r.project.id} joined={joined} />
  ) : (
    <Section title="No notes yet" description="Run this in the repository on your computer. Your notes then show up here and on your other computers.">
      <CopyBlock text="mental sync" label="Copy sync command" />
    </Section>
  );
  if (!joined) return own;
  return (
    <div className="stack">
      <div className="segment" role="group" aria-label="Whose notes">
        {(['me', 'team'] as const).map((w) => (
          <button key={w} type="button" aria-pressed={whose === w} onClick={() => setWhose(w)}>
            {w === 'me' ? 'Mine' : 'Team'}
          </button>
        ))}
      </div>
      {whose === 'me' ? own : <TeamNotes repository={r.id!} />}
    </div>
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
      <Section title="This repository">
        {load.status === 'loading' ? (
          <p role="status">Loading plan…</p>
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
      <Section title="Your account">
        <p>{proMessage(me.pro)}</p>
        {me.pro.state !== 'active' && load.status !== 'loading' && !plan?.active && <RequestAccess request={me.access_request} />}
      </Section>
    </div>
  );
}

/** `onChecked` reads the repository again after GitHub was asked: someone else can have installed the app since the stored list. */
function AppState({ repository: r, onChecked }: { repository: Repository; onChecked: () => void }) {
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
            Install the app on GitHub
          </a>
        )}
        <button
          type="button"
          className="btn secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await api.refreshRepositories();
              setChecked(true);
              onChecked();
            }, 'We could not ask GitHub. Try again.')
          }
        >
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

function SettingsTab({ repository: r, onChecked }: { repository: Repository; onChecked: () => void }) {
  return (
    <div className="stack">
      {r.app !== null && (
        <Section title="GitHub" description="Mental reads the name of the repository and your access to it. It does not ask GitHub for your code.">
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
          after="/"
        />
      ) : (
        r.app === null && <p>There is nothing to set here.</p>
      )}
    </div>
  );
}

/** One repository: the notes, the team sync, the plan, and settings. `id` is that of the own project or of the repository. */
export function RepositoryPage({ id, tab, me }: { id: string; tab: TabId; me: Me }) {
  const { path, navigate } = useRouter();
  const [load, reload] = useLoad(api.repositories, 'We could not load this repository.');
  const crumb = <Link to="/">Repositories</Link>;
  const repository = load.status === 'ready' ? load.data.repositories.find((r) => r.project?.id === id || r.id === id || r.take_back === id) : undefined;

  if (load.status !== 'ready')
    return (
      <div className="page">
        <PageHeader title="Repository" crumb={crumb} />
        {load.status === 'loading' ? <p role="status">Loading repository…</p> : <LoadError message={load.message} onRetry={reload} />}
      </div>
    );
  if (!repository)
    return (
      <div className="page">
        <PageHeader title="Repository not in your list" crumb={crumb} />
        <ListProblems list={load.data} returnTo={path} />
        <p>Your access on GitHub ended, the Mental app was removed from it, or the address is wrong. Notes that you synced stay in your list.</p>
      </div>
    );

  const panel = {
    notes: <NotesTab repository={repository} />,
    team: <TeamTab key={repository.id} repository={repository} install={<AppState repository={repository} onChecked={reload} />} onChange={reload} />,
    plan: <PlanTab repository={repository} me={me} />,
    settings: <SettingsTab repository={repository} onChecked={reload} />,
  };
  return (
    <div className="page">
      <PageHeader title={repository.name} crumb={crumb} meta={<RepositoryBadges repository={repository} />} />
      <ListProblems list={load.data} returnTo={path} owner={repository.name.split('/')[0]} />
      {repository.frozen && <Notice>{FROZEN[repository.frozen]} Your own notes are not affected.</Notice>}
      <Tabs
        label="Repository sections"
        tabs={REPOSITORY_TABS.map((t) => ({ id: t.id, label: t.label, content: panel[t.id] }))}
        selected={tab}
        onSelect={(next) => navigate(`/repositories/${encodeURIComponent(id)}${next === 'notes' ? '' : `/${next}`}`)}
      />
    </div>
  );
}
