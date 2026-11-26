import { api } from '../api';
import { formatTime, useLoad, usePageHeading } from '../hooks';

/** Read-only list of the account's projects. */
export function ProjectsPage() {
  const heading = usePageHeading('Projects');
  const [load, reload] = useLoad(() => api.projects(), 'We could not load your projects.');
  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        Projects
      </h1>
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
          <p>No projects yet. They appear here once one of your devices starts syncing a project.</p>
        ) : (
          <ul className="list">
            {load.data.projects.map((p) => (
              <li className="item" key={p.id}>
                <h2>{p.name}</h2>
                <dl className="facts compact">
                  <dt>Kind</dt>
                  <dd>{p.kind}</dd>
                  <dt>Origins</dt>
                  <dd>
                    {p.origins.length === 0 ? (
                      'None'
                    ) : (
                      <ul className="plain">
                        {p.origins.map((o) => (
                          <li key={o} className="mono">
                            {o}
                          </li>
                        ))}
                      </ul>
                    )}
                  </dd>
                  <dt>Created</dt>
                  <dd>
                    <time dateTime={new Date(p.created_at).toISOString()}>{formatTime(p.created_at)}</time>
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
