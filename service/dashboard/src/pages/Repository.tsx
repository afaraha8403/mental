import { useEffect, useRef, useState } from 'react';
import { api, type Me, type NoteRow, type Repository } from '../api';
import { formatDate, formatTime, useAction, useLoad } from '../hooks';
import { Link, useRouter } from '../router';
import { Badge, CopyBlock, EmptyState, LoadError, Notice, PageHeader, Section } from '../ui';
import { proMessage, RequestAccess, Tabs } from '../widgets';
import { DeleteProject } from './DeleteProject';
import { ListProblems, RepositoryBadges } from './Repositories';

/** The tabs of the repository page, with the last part of the address of each. */
export const REPOSITORY_TABS = [
  { id: 'notes', label: 'Notes', path: '' },
  { id: 'plan', label: 'Plan', path: 'plan' },
  { id: 'settings', label: 'Settings', path: 'settings' },
] as const;

type TabId = (typeof REPOSITORY_TABS)[number]['id'];

const KIND: Record<NoteRow['kind'], string> = { hop: 'Journal', decision: 'Decision', attention: 'Attention', note: 'Note' };

const FROZEN: Record<NonNullable<Repository['frozen']>, string> = {
  new_owner: 'This repository has a new owner, so team sync stopped.',
  app_removed: 'The Mental app was removed from this repository, so team sync stopped.',
  deleted: 'This repository was deleted on GitHub, so team sync stopped.',
};

const RIGHTS: Record<NonNullable<Repository['permission']>, string> = { read: 'Read', push: 'Write', admin: 'Admin' };

/** A journal entry has only its day, which must not move with the time zone. */
const when = (at: string) => (at.length === 10 ? formatDate(new Date(`${at}T00:00`).getTime()) : formatTime(Date.parse(at)));

function NoteList({ project }: { project: string }) {
  const [load, reload] = useLoad(() => api.notes(project), 'We could not load your notes.');
  const [older, setOlder] = useState<{ notes: NoteRow[]; next: number | null } | null>(null);
  const more = useAction();
  const items = useRef<HTMLUListElement>(null);
  const [firstNew, setFirstNew] = useState<number | null>(null);
  // The button goes away with the last page, so the focus moves to the notes that came.
  useEffect(() => {
    if (firstNew !== null) (items.current?.children[firstNew] as HTMLElement | undefined)?.focus();
  }, [firstNew]);
  if (load.status === 'loading') return <p role="status">Loading notes…</p>;
  if (load.status === 'error') return <LoadError message={load.message} onRetry={reload} />;
  const notes = [...load.data.notes, ...(older?.notes ?? [])];
  const next = older ? older.next : load.data.next;
  if (notes.length === 0)
    return (
      <EmptyState title="No notes here yet">
        Notes that you write with Mental in this repository show up here after the next sync.
      </EmptyState>
    );

  async function showMore() {
    await more.run(async () => {
      const page = await api.notes(project, next!);
      setOlder({ notes: [...(older?.notes ?? []), ...page.notes], next: page.next });
      setFirstNew(notes.length);
    }, 'We could not load more notes. Try again.');
  }

  return (
    <div className="stack">
      <p className="muted">
        These notes are not shared with anyone. The last synced come first. To read one, run <code>mental dashboard</code> on your computer.
      </p>
      <ul className="rows" aria-label="Notes" ref={items}>
        {notes.map((n) => (
          <li key={n.key} tabIndex={-1}>
            <span className="row-main">
              <span className="row-title">{n.title}</span>
              <span className="row-sub">
                {KIND[n.kind]} · <time dateTime={n.at}>{when(n.at)}</time>
              </span>
            </span>
            {n.status && <Badge>{n.status}</Badge>}
          </li>
        ))}
      </ul>
      {more.error && (
        <p role="alert" className="error">
          {more.error}
        </p>
      )}
      {next !== null && (
        <div className="actions">
          <button type="button" className="btn secondary" disabled={more.busy} onClick={() => void showMore()}>
            {more.busy ? 'Loading…' : 'Show more'}
          </button>
        </div>
      )}
    </div>
  );
}

function PlanTab({ me }: { me: Me }) {
  return (
    <Section title="Plan">
      <p>{proMessage(me.pro)}</p>
      {me.pro.state !== 'active' && <RequestAccess request={me.access_request} />}
    </Section>
  );
}

function AppState({ repository: r }: { repository: Repository }) {
  if (r.app === 'installed') return <p>The Mental app is installed on this repository.</p>;
  if (r.app === 'suspended') return <p>The Mental app is suspended for this repository. Someone who manages the app can unsuspend it in the GitHub settings.</p>;
  return (
    <>
      <p>The Mental app is not installed on this repository, or you have no access to it on GitHub. Your own notes sync without the app. Sharing notes with a team needs it.</p>
      <p>
        GitHub can suggest <strong>All repositories</strong>. To add only this one, choose <strong>Only select repositories</strong> there and pick {r.name}.
      </p>
      <div className="actions">
        <a className="btn" href={api.installUrl(r.project?.id)}>
          Install the app on GitHub
        </a>
      </div>
    </>
  );
}

function SettingsTab({ repository: r }: { repository: Repository }) {
  return (
    <div className="stack">
      {r.app !== null && (
        <Section title="GitHub" description="Mental reads the name of the repository and your access to it. Never your code.">
          {r.permission && (
            <dl className="facts compact">
              <dt>Your access</dt>
              <dd>{RIGHTS[r.permission]}</dd>
            </dl>
          )}
          <AppState repository={r} />
        </Section>
      )}
      {r.project ? (
        <DeleteProject
          project={r.project}
          title="Delete synced notes"
          description="Deletes your notes of this repository from Mental Pro. The notes on your computers stay. It cannot be undone."
          scope="from Mental Pro"
          after="/"
          personal
        />
      ) : (
        r.app === null && <p>There is nothing to set here.</p>
      )}
    </div>
  );
}

/** One repository: the person's own notes, the plan, and settings. `id` is that of the own project or of the repository. */
export function RepositoryPage({ id, tab, me }: { id: string; tab: TabId; me: Me }) {
  const { path, navigate } = useRouter();
  const [load, reload] = useLoad(api.repositories, 'We could not load this repository.');
  const crumb = <Link to="/">Repositories</Link>;
  const repository = load.status === 'ready' ? load.data.repositories.find((r) => r.project?.id === id || r.id === id) : undefined;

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
    notes: repository.project ? (
      <NoteList project={repository.project.id} />
    ) : (
      <Section title="No notes yet" description="Run this in the repository on your computer. Your notes then show up here and on your other computers.">
        <CopyBlock text="mental sync" label="Copy sync command" />
      </Section>
    ),
    plan: <PlanTab me={me} />,
    settings: <SettingsTab repository={repository} />,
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
