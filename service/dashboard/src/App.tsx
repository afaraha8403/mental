import type { ReactNode } from 'react';
import { GitHubDone, SignIn } from './pages/Auth';
import { DevicePage } from './pages/Device';
import { DevicesPage } from './pages/Devices';
import { HomePage } from './pages/Home';
import { NotesPage } from './pages/Notes';
import { RepositoriesPage } from './pages/Repositories';
import { RepositoryPage, REPOSITORY_TABS } from './pages/Repository';
import { legacyAccountTarget, SETTINGS_SECTIONS, SettingsPage } from './pages/Settings';
import { icons } from './icons';
import { isBackFromGitHub } from './repositories';
import { Link, Redirect, Router, useRouter } from './router';
import { SessionProvider, useSession } from './session';
import { Shell } from './Shell';
import { LoadError, CardHeader } from './ui';

/** The pages that a person comes back to after they sign in. */
const RETURN_TO = /^\/(?:device|notes|repositories(?:\/.*)?)$/;

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card narrow">
      <CardHeader title={title} />
      {children}
    </section>
  );
}

function Routes() {
  const { path, search } = useRouter();
  const { state, refresh } = useSession();

  if (path === '/auth/github/done') return <GitHubDone />;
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
  if (state.status === 'out') return <SignIn returnTo={RETURN_TO.test(path) ? path + (path === '/device' ? '' : search) : '/'} />;

  const repository = /^\/repositories\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  const tab = repository && REPOSITORY_TABS.find((t) => t.path === (repository[2] ?? ''));
  if (tab) return <RepositoryPage id={decodeURIComponent(repository[1]!)} tab={tab.id} me={state.me} key={repository[1]} />;

  if (path === '/account' || path.startsWith('/account/')) return <Redirect to={legacyAccountTarget(path, window.location.hash)} />;
  // GitHub sends the person here from its install page.
  if (path === '/' && isBackFromGitHub()) return <Redirect to={`/repositories${search}`} />;
  const settings = SETTINGS_SECTIONS.find((s) => s.path === path);
  if (settings) return <SettingsPage me={state.me} section={settings.id} />;

  switch (path) {
    case '/':
      return <HomePage />;
    case '/notes':
      return <NotesPage />;
    case '/repositories':
      return <RepositoriesPage />;
    case '/devices':
      return <DevicesPage />;
    case '/device':
      return <DevicePage />;
    default:
      return (
        <Message title="Page not found">
          <div className="actions">
            <Link to="/" className="btn">
              {icons.back}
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
