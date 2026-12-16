import { useState, type FormEvent } from 'react';
import { api, ApiError, type Project } from '../api';
import { describeError, useLoad } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';
import { Dialog, EmptyState, LiveNotice, LoadError, PageHeader } from '../ui';

const MAX_NAME = 100;

/** Validates a project name: 1 to 100 characters after trimming. Returns an error message or null. */
export function validateProjectName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Enter a name.';
  if (n.length > MAX_NAME) return `Use ${MAX_NAME} characters or fewer.`;
  return null;
}

/** Plain-language text for the codes that create and rename can return. */
function projectError(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.code === 'project_limit') return 'You have reached the limit of 50 projects. Delete one first.';
    if (e.code === 'conflict') return 'You already have a personal project. There can be only one.';
  }
  return describeError(e, fallback);
}

function CreateProject({ onCreated, onCancel }: { onCreated: (name: string) => void; onCancel: () => void }) {
  const { expire } = useSession();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'repo' | 'personal'>('repo');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = validateProjectName(name);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.createProject(name.trim(), kind);
      const made = name.trim();
      setName('');
      setKind('repo');
      onCreated(made);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(projectError(err, 'We could not create the project. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label="New project">
      <div className="field">
        <label htmlFor="new-project-name">Project name</label>
        <input
          id="new-project-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'new-project-error' : undefined}
        />
      </div>
      <fieldset className="field choice">
        <legend>Kind</legend>
        <label className="radio">
          <input type="radio" name="kind" checked={kind === 'repo'} onChange={() => setKind('repo')} /> Repository
        </label>
        <label className="radio">
          <input type="radio" name="kind" checked={kind === 'personal'} onChange={() => setKind('personal')} /> Personal
          (notes that belong to no repository; one per account)
        </label>
      </fieldset>
      {error && (
        <p id="new-project-error" role="alert" className="error">
          {error}
        </p>
      )}
      <div className="btn-group">
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Creating…' : 'Create project'}
        </button>
        <button type="button" className="btn secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** The viewer's role in one list row: Owner for a personal project, the project role for a team project. */
function rowRole(p: Project): string {
  if (!p.team) return 'Owner';
  if (p.my_role) return cap(p.my_role);
  return p.team_role ? `Team ${p.team_role}` : 'Member';
}
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A project as one row. The whole row is the link to the project page. */
function ProjectRow({ project: p }: { project: Project }) {
  return (
    <li className="row-whole">
      <Link to={`/projects/${p.id}`} className="row-link">
        <span className="row-main">
          <span className="row-title">{p.name}</span>
          <span className="row-sub mono">{p.origins.length === 0 ? 'No repository linked' : p.origins.join(', ')}</span>
        </span>
        <span className="row-meta">
          <span>{p.team ? p.team.name : 'Personal'}</span>
          <span>{p.member_count === 1 ? '1 member' : `${p.member_count} members`}</span>
          <span>{rowRole(p)}</span>
        </span>
      </Link>
    </li>
  );
}

/** Every project the account can see, personal and team, as one list that can be narrowed to one owner. */
export function ProjectsPage() {
  const [load, reload] = useLoad(() => api.projects(), 'We could not load your projects.');
  const [created, setCreated] = useState('');
  const [creating, setCreating] = useState(false);
  const [owner, setOwner] = useState('all');
  const newProject = (
    <button type="button" className="btn" onClick={() => setCreating(true)}>
      New project
    </button>
  );
  const all = load.status === 'ready' ? load.data.projects : [];
  const teams = [...new Map(all.filter((p) => p.team).map((p) => [p.team!.id, p.team!.name])).entries()];
  const shown = all.filter((p) => (owner === 'all' ? true : owner === 'personal' ? !p.team : p.team?.id === owner));
  return (
    <div className="page">
      <PageHeader
        title="Projects"
        description="Every project you can see: your own, and the ones your teams share. Open one to see who is in it."
        actions={newProject}
      />
      <Dialog open={creating} title="New project" onClose={() => setCreating(false)}>
        <CreateProject
          onCancel={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            setCreated(name);
            reload();
          }}
        />
      </Dialog>
      <LiveNotice message={created ? `Created ${created}.` : ''} />
      {load.status === 'loading' && <p role="status">Loading projects…</p>}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' &&
        (all.length === 0 ? (
          <EmptyState title="No projects yet">
            Create one with New project, or run <code>mental sync</code> in a repository.
          </EmptyState>
        ) : (
          <div className="stack">
            {teams.length > 0 && (
              <div className="field inline">
                <label htmlFor="project-owner">Show</label>
                <select id="project-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="all">All projects</option>
                  <option value="personal">Personal</option>
                  {teams.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {shown.length === 0 ? (
              <p>Nothing here.</p>
            ) : (
              <ul className="rows" aria-label="Projects">
                {shown.map((p) => (
                  <ProjectRow key={p.id} project={p} />
                ))}
              </ul>
            )}
          </div>
        ))}
    </div>
  );
}
