import { useState, type FormEvent } from 'react';
import { api, ApiError, type Project } from '../api';
import { describeError, formatTime, useLoad, usePageHeading } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';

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

function CreateProject({ onCreated }: { onCreated: (name: string) => void }) {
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
    <form className="item" onSubmit={submit} noValidate aria-labelledby="create-heading">
      <h2 id="create-heading">New project</h2>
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
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Creating…' : 'Create project'}
      </button>
    </form>
  );
}

function ProjectItem({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const { expire } = useSession();
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view');
  const [name, setName] = useState(project.name);
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mine = project.owner_type === 'account';

  async function run(action: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    setError('');
    try {
      await action();
      setMode('view');
      setConfirm('');
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else setError(projectError(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const problem = validateProjectName(name);
    if (problem) {
      setError(problem);
      return;
    }
    const next = name.trim();
    if (next === project.name) {
      setMode('view');
      return;
    }
    void run(() => api.renameProject(project.id, next), 'We could not rename the project. Try again.');
  }

  function remove(e: FormEvent) {
    e.preventDefault();
    if (confirm !== project.name) return;
    void run(() => api.deleteProject(project.id, confirm), 'We could not delete the project. Nothing was deleted. Try again.');
  }

  if (mode === 'rename') {
    return (
      <li className="item">
        <form onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor={`name-${project.id}`}>Project name</label>
            <input
              id={`name-${project.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `err-${project.id}` : undefined}
              autoFocus
            />
          </div>
          {error && (
            <p id={`err-${project.id}`} role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn" disabled={busy}>
              Save
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setMode('view');
                setName(project.name);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className="item">
      <h2>{project.name}</h2>
      <dl className="facts compact">
        <dt>Kind</dt>
        <dd>{project.kind}</dd>
        <dt>Origins</dt>
        <dd>
          {project.origins.length === 0 ? (
            'None'
          ) : (
            <ul className="plain">
              {project.origins.map((o) => (
                <li key={o} className="mono">
                  {o}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Created</dt>
        <dd>
          <time dateTime={new Date(project.created_at).toISOString()}>{formatTime(project.created_at)}</time>
        </dd>
      </dl>
      {error && mode === 'view' && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {mine && mode === 'view' && (
        <div className="actions">
          <button type="button" className="btn secondary" onClick={() => setMode('rename')}>
            Rename{" "}
            <span className="sr-only">{project.name}</span>
          </button>
          <button type="button" className="btn secondary" onClick={() => setMode('delete')}>
            Delete{" "}
            <span className="sr-only">{project.name}</span>
          </button>
        </div>
      )}
      {!mine && (
        <p>
          Managed by your team.{' '}
          <Link to={`/projects/${project.id}/members`}>
            Members <span className="sr-only">of {project.name}</span>
          </Link>
        </p>
      )}
      {mode === 'delete' && (
        <form className="confirm" onSubmit={remove} noValidate aria-label={`Confirm deleting ${project.name}`}>
          <p>
            This permanently deletes <strong>{project.name}</strong> and everything synced for it on every device. It
            cannot be undone. Local Mental notes on your computers are not touched.
          </p>
          <div className="field">
            <label htmlFor={`confirm-${project.id}`}>
              Type <code>{project.name}</code> to confirm
            </label>
            <input
              id={`confirm-${project.id}`}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </div>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn danger" disabled={busy || confirm !== project.name}>
              {busy ? 'Deleting…' : 'Delete project'}
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setMode('view');
                setConfirm('');
                setError('');
              }}
            >
              Keep it
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** The account's projects: create, rename, delete and see origins. */
export function ProjectsPage() {
  const heading = usePageHeading('Projects');
  const [load, reload] = useLoad(() => api.projects(), 'We could not load your projects.');
  const [created, setCreated] = useState('');
  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        Projects
      </h1>
      <CreateProject
        onCreated={(name) => {
          setCreated(name);
          reload();
        }}
      />
      <p role="status" className={created ? 'notice' : 'sr-only'}>
        {created ? `Created ${created}.` : ''}
      </p>
      {load.status === 'loading' && <p role="status">Loading projects…</p>}
      {load.status === 'error' && (
        <div role="alert">
          <p className="error">{load.message}</p>
          <button type="button" className="btn secondary" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {load.status === 'ready' &&
        (load.data.projects.length === 0 ? (
          <p>No projects yet. Create one above, or run <code>mental sync</code> in a repository.</p>
        ) : (
          <ul className="list">
            {load.data.projects.map((p) => (
              <ProjectItem key={p.id} project={p} onChanged={reload} />
            ))}
          </ul>
        ))}
    </section>
  );
}
