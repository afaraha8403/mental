import { useState, type FormEvent } from 'react';
import { api, type TeamDetail, type TeamProject } from '../api';
import { useAction } from '../hooks';
import { Link } from '../router';
import { Badge, EmptyState, LiveNotice, Section } from '../ui';
import { teamError } from './Teams';

/** One team project: rename for managers, delete (confirm by name) for owners and admins. */
function TeamProjectItem({ project: p, admin, reload }: { project: TeamProject; admin: boolean; reload: () => void }) {
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view');
  const [name, setName] = useState(p.name);
  const [confirm, setConfirm] = useState('');
  const [invalid, setInvalid] = useState('');
  const { busy, error, setError, run } = useAction();
  const canRename = admin || p.can_manage === true;

  function close() {
    setMode('view');
    setName(p.name);
    setConfirm('');
    setInvalid('');
    setError('');
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    const problem = n.length === 0 ? 'Enter a name.' : n.length > 100 ? 'Use 100 characters or fewer.' : '';
    setInvalid(problem);
    if (problem) return;
    if (n === p.name) return close();
    if (await run(() => api.renameProject(p.id, n), (err) => teamError(err, 'We could not rename the project. Try again.'))) {
      close();
      reload();
    }
  }

  async function remove(e: FormEvent) {
    e.preventDefault();
    if (confirm !== p.name) return;
    if (await run(() => api.deleteProject(p.id, confirm, false), (err) => teamError(err, 'We could not delete the project. Nothing was deleted. Try again.'))) {
      close();
      reload();
    }
  }

  const message = invalid || error;
  return (
    <li className="item">
      {mode === 'rename' ? (
        <form onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor={`rename-${p.id}`}>New name for {p.name}</label>
            <input
              id={`rename-${p.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={message ? true : undefined}
              aria-describedby={message ? `rename-error-${p.id}` : undefined}
              autoFocus
            />
          </div>
          {message && (
            <p id={`rename-error-${p.id}`} role="alert" className="error">
              {message}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn" disabled={busy}>
              Save
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="item-head">
            <h2>
              <Link to={`/projects/${p.id}`}>{p.name}</Link>
            </h2>
          </div>
          <div className="meta">
            <Badge>Join: {p.join_policy === 'request' ? 'by request' : 'admin admits'}</Badge>
            {p.membership?.status === 'active' && <Badge tone="ok">{p.membership.role}</Badge>}
            {p.membership?.status === 'requested' && <Badge tone="warn">Request pending</Badge>}
          </div>
          {p.origins.length > 0 && (
            <ul className="plain">
              {p.origins.map((o) => (
                <li key={o} className="mono">
                  {o}
                </li>
              ))}
            </ul>
          )}
          {error && mode === 'view' && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <Link to={`/projects/${p.id}/members`} className="btn secondary">
              Members <span className="sr-only">of {p.name}</span>
            </Link>
            {canRename && (
              <button type="button" className="btn secondary" onClick={() => setMode('rename')}>
                Rename <span className="sr-only">{p.name}</span>
              </button>
            )}
            {admin && (
              <button type="button" className="btn secondary" onClick={() => setMode('delete')}>
                Delete <span className="sr-only">{p.name}</span>
              </button>
            )}
          </div>
        </>
      )}
      {mode === 'delete' && (
        <form className="confirm" onSubmit={remove} noValidate aria-label={`Confirm deleting ${p.name}`}>
          <p>
            This permanently deletes <strong>{p.name}</strong> and everything synced for it, for every member. It cannot
            be undone. Local Mental notes on people's computers are not touched.
          </p>
          <div className="field">
            <label htmlFor={`confirm-${p.id}`}>
              Type <code>{p.name}</code> to confirm
            </label>
            <input
              id={`confirm-${p.id}`}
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
            <button type="submit" className="btn danger" disabled={busy || confirm !== p.name}>
              {busy ? 'Deleting…' : 'Delete project'}
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Keep it
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

/** The team's projects, with a create form for admins. */
export function TeamProjects({ detail, admin, reload }: { detail: TeamDetail; admin: boolean; reload: () => void }) {
  const [name, setName] = useState('');
  const [origin, setOrigin] = useState('');
  const [invalid, setInvalid] = useState('');
  const [created, setCreated] = useState('');
  const { busy, error, run } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    const problem = n.length === 0 ? 'Enter a name.' : n.length > 100 ? 'Use 100 characters or fewer.' : '';
    setInvalid(problem);
    if (problem) return;
    const o = origin.trim();
    if (await run(() => api.createTeamProject(detail.team.id, n, o || undefined), (err) => teamError(err, 'We could not create the project. Try again.'))) {
      setName('');
      setOrigin('');
      setCreated(n);
      reload();
    }
  }

  const message = invalid || error;
  return (
    <div className="stack">
      {detail.projects.length === 0 ? (
        <EmptyState title="This team has no projects yet" />
      ) : (
        <ul className="cards">
          {detail.projects.map((p) => (
            <TeamProjectItem key={p.id} project={p} admin={admin} reload={reload} />
          ))}
        </ul>
      )}
      {admin && (
        <Section title="New team project" form={{ onSubmit: submit }}>
          <div className="field">
            <label htmlFor="team-project-name">Project name</label>
            <input
              id="team-project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={message ? true : undefined}
              aria-describedby={message ? 'team-project-error' : undefined}
            />
          </div>
          <div className="field">
            <label htmlFor="team-project-origin">Repository origin (optional)</label>
            <input
              id="team-project-origin"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="github.com/your-team/your-repo"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          {message && (
            <p id="team-project-error" role="alert" className="error">
              {message}
            </p>
          )}
          <LiveNotice message={created ? `Created ${created}.` : ''} />
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </Section>
      )}
    </div>
  );
}
