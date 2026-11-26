import { useState, type FormEvent } from 'react';
import { api, type TeamDetail } from '../api';
import { useAction } from '../hooks';
import { Link } from '../router';
import { teamError } from './Teams';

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
    <div>
      {detail.projects.length === 0 ? (
        <p>This team has no projects yet.</p>
      ) : (
        <ul className="list">
          {detail.projects.map((p) => (
            <li key={p.id} className="item">
              <div className="item-head">
                <h2>{p.name}</h2>
                <span className="badge">Join: {p.join_policy === 'request' ? 'by request' : 'admin admits'}</span>
                {p.membership?.status === 'active' && <span className="badge">{p.membership.role}</span>}
                {p.membership?.status === 'requested' && <span className="badge">Request pending</span>}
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
              <p>
                <Link to={`/projects/${p.id}/members`} className="btn secondary">
                  Members <span className="sr-only">of {p.name}</span>
                </Link>
              </p>
            </li>
          ))}
        </ul>
      )}
      {admin && (
        <form className="item" onSubmit={submit} noValidate aria-labelledby="new-team-project-heading">
          <h2 id="new-team-project-heading">New team project</h2>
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
          <p role="status" className={created ? 'notice' : 'sr-only'}>
            {created ? `Created ${created}.` : ''}
          </p>
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Creating…' : 'Create project'}
          </button>
        </form>
      )}
    </div>
  );
}
