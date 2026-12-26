import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from './api';
import { icons, Logo } from './icons';
import { SecurityNoticeBanner } from './pages/Notices';
import { Link, useRouter } from './router';
import { accountLabel, useSession } from './session';
import { useTheme } from './theme';
import { ProBanner } from './widgets';

const NAV = [
  { to: '/', label: 'Repositories', icon: icons.repositories, also: '/repositories/' },
  { to: '/teams', label: 'Teams', icon: icons.teams },
  { to: '/devices', label: 'Devices', icon: icons.devices },
  { to: '/settings', label: 'Settings', icon: icons.settings },
];

function Brand() {
  return (
    <Link to="/" className="brand">
      <Logo />
      Mental <span className="brand-tag">Pro</span>
    </Link>
  );
}

/** What the header holds on every page, like the header of the website: the docs and the theme switch. */
function HeaderActions({ children }: { children?: ReactNode }) {
  const [theme, toggle] = useTheme();
  return (
    <div className="head-actions">
      <a className="head-link" href="https://getmental.dev/docs/pro/">
        Docs
      </a>
      <button type="button" className="icon-btn" aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'} onClick={toggle}>
        {theme === 'dark' ? icons.sun : icons.moon}
      </button>
      {children}
    </div>
  );
}

/** The account's Pro state and any unread security notice, in one compact box at the top of the content. */
function StatusArea() {
  const { state } = useSession();
  const { path } = useRouter();
  if (state.status !== 'in') return null;
  return (
    <div role="group" aria-label="Account status" className="status-area">
      {!path.endsWith('/plan') && <ProBanner pro={state.me.pro} request={state.me.access_request} teamPro={state.me.team_pro} />}
      <SecurityNoticeBanner notices={state.me.notices} />
    </div>
  );
}

/**
 * Signed-in navigation: a sidebar from 900px up; below that a top bar whose Menu button
 * discloses the same links. Escape and any navigation close the menu.
 */
function SideNav() {
  const { state, expire } = useSession();
  const { path, navigate } = useRouter();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const panel = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (first.current) first.current = false;
    else if (open) panelRef.current?.querySelector<HTMLElement>('a')?.focus();
  }, [open]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    setOpen(false);
    button.current?.focus();
  }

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

  const signedInAs = accountLabel(state);

  return (
    <header className="side" data-open={open} onKeyDown={onKeyDown}>
      <div className="side-head">
        <Brand />
        <HeaderActions>
          <button ref={button} type="button" className="menu-btn" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
            {open ? icons.close : icons.menu}
            Menu
          </button>
        </HeaderActions>
      </div>
      <div id={panel} ref={panelRef} className="side-panel">
        <nav className="nav" aria-label="Main">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} aria-current={path === n.to || path.startsWith(n.also ?? `${n.to}/`) ? 'page' : undefined}>
                  {n.icon}
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-account">
          {signedInAs && (
            <p>
              <Link to="/settings">{`Account: ${signedInAs}`}</Link>
            </p>
          )}
          <button type="button" className="btn secondary" onClick={() => void signOut()} disabled={leaving}>
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}

/** The page frame: skip link, navigation, one status area and the `main` landmark. */
export function Shell({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const signedIn = state.status === 'in';
  return (
    <div className={signedIn ? 'shell with-nav' : 'shell'}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {signedIn ? (
        <SideNav />
      ) : (
        <header className="topbar">
          <div className="side-head">
            <Brand />
            <HeaderActions />
          </div>
        </header>
      )}
      <div className="content">
        <div className="content-inner">
          <StatusArea />
          <main id="main">{children}</main>
        </div>
      </div>
    </div>
  );
}
