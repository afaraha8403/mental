import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api } from './api';
import { SecurityNoticeBanner } from './pages/Notices';
import { Link, useRouter } from './router';
import { useSession } from './session';
import { ProBanner } from './widgets';

const NAV = [
  { to: '/', label: 'Home' },
  { to: '/projects', label: 'Projects' },
  { to: '/teams', label: 'Teams' },
  { to: '/devices', label: 'Devices' },
  { to: '/settings', label: 'Settings' },
];

function Brand() {
  return (
    <Link to="/" className="brand">
      Mental <span>Pro</span>
    </Link>
  );
}

/** The account's Pro state and any unread security notice, in one compact box at the top of the content. */
function StatusArea() {
  const { state } = useSession();
  const { path } = useRouter();
  if (state.status !== 'in') return null;
  return (
    <div role="group" aria-label="Account status" className="status-area">
      {path !== '/settings/plan' && (
        <ProBanner pro={state.me.pro} request={state.me.access_request} showRequest={path !== '/'} teamPro={state.me.team_pro} />
      )}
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

  const email = state.status === 'in' ? (state.me.account.emails.find((m) => m.is_primary) ?? state.me.account.emails[0])?.email : undefined;

  return (
    <header className="side" data-open={open} onKeyDown={onKeyDown}>
      <div className="side-head">
        <Brand />
        <button ref={button} type="button" className="menu-btn" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            {open ? <path d="M5 5l10 10M15 5L5 15" /> : <path d="M3 5h14M3 10h14M3 15h14" />}
          </svg>
          Menu
        </button>
      </div>
      <div id={panel} ref={panelRef} className="side-panel">
        <nav className="nav" aria-label="Main">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} aria-current={path === n.to || (n.to !== '/' && path.startsWith(`${n.to}/`)) ? 'page' : undefined}>
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="side-account">
          {email && (
            <p>
              <Link to="/settings">{`Account: ${email}`}</Link>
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
        <header className="anon-bar">
          <Brand />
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
