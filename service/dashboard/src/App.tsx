import type { ReactNode } from 'react';
import { GitHubDone, Recover, SignIn, Verify, VerifyEmail } from './pages/Auth';
import { DevicePage } from './pages/Device';
import { DevicesPage } from './pages/Devices';
import { HomePage } from './pages/Home';
import { JoinPage } from './pages/Join';
import { MergePage } from './pages/Merge';
import { ProjectPage } from './pages/Project';
import { ProjectsPage } from './pages/Projects';
import { legacyAccountTarget, SETTINGS_SECTIONS, SettingsPage } from './pages/Settings';
import { TeamPage, TeamsPage } from './pages/Teams';
import { Link, Redirect, Router, useRouter } from './router';
import { SessionProvider, useSession } from './session';
import { Shell } from './Shell';
import { LoadError, PageHeader } from './ui';

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card narrow">
      <PageHeader title={title} />
      {children}
    </section>
  );
}

function Routes() {
  const { path } = useRouter();
  const { state, refresh } = useSession();

  if (path === '/auth/verify') return <Verify />;
  if (path === '/auth/verify-email') return <VerifyEmail />;
  if (path === '/auth/github/done') return <GitHubDone />;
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
        <LoadError message={state.message} onRetry={() => void refresh()} />
      </Message>
    );
  if (state.status === 'out') return <SignIn returnToDevice={path === '/device'} />;

  const team = /^\/teams\/([^/]+)$/.exec(path);
  if (team) return <TeamPage id={decodeURIComponent(team[1]!)} key={team[1]} />;
  const teamInvites = /^\/teams\/([^/]+)\/invites$/.exec(path);
  if (teamInvites) return <Redirect to={`/teams/${teamInvites[1]}`} />;
  const project = /^\/projects\/([^/]+)(?:\/(members))?$/.exec(path);
  if (project) return <ProjectPage id={decodeURIComponent(project[1]!)} tab={project[2] ? 'members' : undefined} key={project[1]} />;

  if (path === '/account' || path.startsWith('/account/')) return <Redirect to={legacyAccountTarget(path, window.location.hash)} />;
  const settings = SETTINGS_SECTIONS.find((s) => s.path === path);
  if (settings) return <SettingsPage me={state.me} section={settings.id} />;

  switch (path) {
    case '/':
      return <HomePage />;
    case '/devices':
      return <DevicesPage />;
    case '/device':
      return <DevicePage />;
    case '/projects':
      return <ProjectsPage />;
    case '/teams':
      return <TeamsPage />;
    default:
      return (
        <Message title="Page not found">
          <div className="actions">
            <Link to="/" className="btn">
              Back to Home
            </Link>
          </div>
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
