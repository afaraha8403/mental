import { useState, type ReactNode } from 'react';
import { api } from './api';
import { AccountPage } from './pages/Account';
import { Recover, SignIn, Verify, VerifyEmail } from './pages/Auth';
import { DevicePage } from './pages/Device';
import { DevicesPage } from './pages/Devices';
import { JoinPage } from './pages/Join';
import { MergePage } from './pages/Merge';
import { SecurityNoticeBanner } from './pages/Notices';
import { ProjectMembersPage } from './pages/ProjectMembers';
import { ProjectsPage } from './pages/Projects';
import { TeamPage, TeamsPage } from './pages/Teams';
import { usePageHeading } from './hooks';
import { Link, Router, useRouter } from './router';
import { SessionProvider, useSession } from './session';
import { ProBanner } from './widgets';

const NAV = [
  { to: '/', label: 'Devices' },
  { to: '/projects', label: 'Projects' },
  { to: '/teams', label: 'Teams' },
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
      {state.status === 'in' && (
        <>
          <ProBanner pro={state.me.pro} />
          <SecurityNoticeBanner notices={state.me.notices} />
        </>
      )}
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

function Routes() {
  const { path } = useRouter();
  const { state, refresh } = useSession();

  if (path === '/auth/verify') return <Verify />;
  if (path === '/auth/verify-email') return <VerifyEmail />;
  if (path === '/recover') return <Recover />;
  if (path === '/merge') return <MergePage />;
  if (path === '/join' || path.startsWith('/join/')) return <JoinPage code={decodeURIComponent(path.slice('/join/'.length))} />;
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

  const team = /^\/teams\/([^/]+)$/.exec(path);
  if (team) return <TeamPage id={decodeURIComponent(team[1]!)} key={team[1]} />;
  const projectMembers = /^\/projects\/([^/]+)\/members$/.exec(path);
  if (projectMembers) return <ProjectMembersPage id={decodeURIComponent(projectMembers[1]!)} key={projectMembers[1]} />;

  switch (path) {
    case '/':
      return <DevicesPage />;
    case '/device':
      return <DevicePage />;
    case '/projects':
      return <ProjectsPage />;
    case '/teams':
      return <TeamsPage />;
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
