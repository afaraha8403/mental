import { useState, type ReactNode } from 'react';
import { api } from './api';
import { AccountPage } from './pages/Account';
import { SignIn, Verify } from './pages/Auth';
import { DevicePage } from './pages/Device';
import { DevicesPage } from './pages/Devices';
import { ProjectsPage } from './pages/Projects';
import { usePageHeading } from './hooks';
import { Link, Router, useRouter } from './router';
import { SessionProvider, useSession } from './session';

const NAV = [
  { to: '/', label: 'Devices' },
  { to: '/projects', label: 'Projects' },
  { to: '/account', label: 'Account' },
];

function Shell({ children }: { children: ReactNode }) {
  const { state, expire } = useSession();
  const { path, navigate } = useRouter();
  const [leaving, setLeaving] = useState(false);

  async function signOut() {
    setLeaving(true);
    try {
      await api.logout();
    } catch {
      // The cookie may remain; the next /me call tells the truth.
    }
    expire();
    setLeaving(false);
    navigate('/', { replace: true });
  }

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="bar">
        <Link to="/" className="brand">
          Mental <span>Pro</span>
        </Link>
        {state.status === 'in' && (
          <nav aria-label="Main">
            <ul>
              {NAV.map((n) => (
                <li key={n.to}>
                  <Link to={n.to} aria-current={path === n.to ? 'page' : undefined}>
                    {n.label}
                  </Link>
                </li>
              ))}
              <li>
                <button type="button" className="linklike" onClick={signOut} disabled={leaving}>
                  Sign out
                </button>
              </li>
            </ul>
          </nav>
        )}
      </header>
      <main id="main">{children}</main>
    </>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  const heading = usePageHeading(title);
  return (
    <section className="card narrow">
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </section>
  );
}

function Join() {
  return (
    <Message title="Team invites">
      <p>Team invites arrive in a later release.</p>
      <Link to="/" className="btn secondary">
        Go to the dashboard
      </Link>
    </Message>
  );
}

function Routes() {
  const { path } = useRouter();
  const { state, refresh } = useSession();

  if (path === '/auth/verify') return <Verify />;
  if (path === '/join' || path.startsWith('/join/')) return <Join />;
  if (state.status === 'loading')
    return (
      <p role="status" className="center">
        Loading…
      </p>
    );
  if (state.status === 'error')
    return (
      <Message title="Something went wrong">
        <p role="alert" className="error">
          {state.message}
        </p>
        <button type="button" className="btn" onClick={() => void refresh()}>
          Try again
        </button>
      </Message>
    );
  if (state.status === 'out') return <SignIn returnToDevice={path === '/device'} />;

  switch (path) {
    case '/':
      return <DevicesPage />;
    case '/device':
      return <DevicePage />;
    case '/projects':
      return <ProjectsPage />;
    case '/account':
      return <AccountPage me={state.me} />;
    default:
      return (
        <Message title="Page not found">
          <Link to="/" className="btn">
            Back to devices
          </Link>
        </Message>
      );
  }
}

/** The whole dashboard: router, session and routes. */
export function App() {
  return (
    <Router>
      <SessionProvider>
        <Shell>
          <Routes />
        </Shell>
      </SessionProvider>
    </Router>
  );
}
