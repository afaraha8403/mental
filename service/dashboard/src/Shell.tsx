import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { api, type Me } from './api';
import { emoji } from './emoji';
import { useSlash } from './hooks';
import { icons, Logo } from './icons';
import { shortName } from './notes';
import { SecurityNoticeBanner } from './pages/Notices';
import { placeId, repositoryPath } from './pages/Repositories';
import { Avatar, RepoPicture } from './people';
import { RepositoriesProvider, useRepositories } from './repositories';
import { Link, useRouter } from './router';
import { accountLabel, useSession } from './session';
import { useTheme } from './theme';
import { Badge } from './ui';
import { ProBanner } from './widgets';

const NAV = [
  { to: '/', label: 'Home', icon: emoji.home },
  { to: '/notes', label: 'Notes', icon: emoji.notes },
  { to: '/repositories', label: 'Repositories', icon: emoji.repository },
  { to: '/devices', label: 'Devices', icon: emoji.device },
];
/** Most synced repositories in the row under the header. */
const PLACES = 12;

/** Pages with a list of notes, which has its own search. */
const HAS_SEARCH = /^\/notes$|^\/repositories\/[^/]+$/;

const isCurrent = (path: string, to: string) => path === to || (to !== '/' && path.startsWith(`${to}/`)) || (to === '/devices' && path === '/device');

function Brand() {
  return (
    <Link to="/" className="brand">
      <Logo />
      Mental <span className="brand-tag">Pro</span>
    </Link>
  );
}

function ThemeButton() {
  const [theme, toggle] = useTheme();
  return (
    <button type="button" className="icon-btn" aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'} onClick={toggle}>
      {theme === 'dark' ? icons.sun : icons.moon}
    </button>
  );
}

const DOCS = 'https://getmental.dev/docs/pro/';

/** What the account needs to know now: missing or ended Pro and unread security notices, in one compact box at the top of the content. */
function StatusArea() {
  const { state } = useSession();
  const { path } = useRouter();
  if (state.status !== 'in') return null;
  return (
    <div role="group" aria-label="Account status" className="status-area">
      {!path.endsWith('/plan') && <ProBanner pro={state.me.pro} request={state.me.access_request} repositories={state.me.repository_pro} />}
      {path !== '/settings/security' && <SecurityNoticeBanner notices={state.me.notices} />}
    </div>
  );
}

/** The repositories that the person syncs, one click away from every page. */
function Places() {
  const { load } = useRepositories();
  const { path } = useRouter();
  const row = useRef<HTMLUListElement>(null);
  const synced = load.status === 'ready' ? load.data.repositories.filter((r) => r.project || r.team === 'joined') : [];
  useEffect(() => {
    row.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [path, synced.length]);
  if (synced.length === 0) return null;
  return (
    <nav className="places-nav" aria-label="Your repositories">
      <ul ref={row}>
        {synced.slice(0, PLACES).map((r) => (
          <li key={placeId(r)}>
            <Link to={repositoryPath(r)} title={r.name} aria-current={isCurrent(path, repositoryPath(r)) ? 'page' : undefined}>
              <RepoPicture repository={r} size={24} />
              {shortName(r.name)}
            </Link>
          </li>
        ))}
        {synced.length > PLACES && (
          <li>
            <Link to="/repositories?show=synced">All {synced.length}</Link>
          </li>
        )}
      </ul>
    </nav>
  );
}

/** Searches the notes of every repository from pages without a list of notes. */
function HeaderSearch() {
  const { navigate } = useRouter();
  const [text, setText] = useState('');
  const box = useRef<HTMLInputElement>(null);
  useSlash(box);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (text.trim()) navigate(`/notes?q=${encodeURIComponent(text.trim())}`);
  }
  return (
    <form className="search head-search" role="search" aria-label="All notes" onSubmit={submit}>
      {icons.search}
      <input ref={box} type="search" aria-label="Search all notes" placeholder="Search all notes" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} enterKeyHint="search" />
      <kbd aria-hidden="true">/</kbd>
    </form>
  );
}

/** The profile picture. It opens who is signed in, the settings, the docs and the way out. */
function Account({ me }: { me: Me }) {
  const { state, expire } = useSession();
  const { path, navigate } = useRouter();
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const panel = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const email = accountLabel(state);
  const name = me.account.display_name ?? (me.github ? me.github.login : email);
  const pro = me.pro.state === 'active' || me.repository_pro.length > 0;

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusin', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusin', away);
    };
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
    navigate('/', { replace: true });
  }

  return (
    <div className="account" ref={box} onKeyDown={onKeyDown}>
      <button ref={button} type="button" className="account-btn" aria-expanded={open} aria-controls={panel} aria-label={`Account: ${email ?? name}`} onClick={() => setOpen(!open)}>
        <Avatar src={me.github?.avatar ?? null} name={name ?? null} size={32} />
        {icons.chevronDown}
      </button>
      <div id={panel} className="account-panel" hidden={!open}>
        <div className="account-who">
          <Avatar src={me.github?.avatar ?? null} name={name ?? null} size={40} />
          <div>
            <p className="account-name">
              {name} {pro && <Badge tone="ok">Pro</Badge>}
            </p>
            {email && email !== name && <p className="account-mail">{email}</p>}
          </div>
        </div>
        <ul>
          <li>
            <Link to="/settings" onClick={() => setOpen(false)}>
              {emoji.settings}
              Settings
            </Link>
          </li>
          <li>
            <a href={DOCS}>
              {icons.external}
              Docs
            </a>
          </li>
          <li>
            <button type="button" onClick={() => void signOut()} disabled={leaving}>
              {icons.signOut}
              Sign out
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}

/** The signed-in header. From 900px up the pages are in it; below that they are a bar at the bottom of the screen. */
function Header({ me }: { me: Me }) {
  const { path } = useRouter();
  return (
    <header className="topbar">
      <div className="topbar-in">
        <Brand />
        <nav className="nav" aria-label="Main">
          <ul>
            {NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} aria-current={path === n.to ? 'page' : isCurrent(path, n.to) ? 'true' : undefined}>
                  {n.icon}
                  <span data-text={n.label}>{n.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="head-actions">
          {!HAS_SEARCH.test(path) && <HeaderSearch />}
          <ThemeButton />
          <Account me={me} />
        </div>
      </div>
    </header>
  );
}

/** The page frame: skip link, navigation, one status area and the `main` landmark. */
export function Shell({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const signedIn = state.status === 'in';
  const frame = (
    <div className={signedIn ? 'shell with-nav' : 'shell'}>
      <a className="skip" href="#main">
        Skip to content
      </a>
      {signedIn ? (
        <>
          <Header me={state.me} />
          <Places />
        </>
      ) : (
        <header className="topbar">
          <div className="topbar-in">
            <Brand />
            <div className="head-actions">
              <a className="head-link" href={DOCS}>
                Docs
              </a>
              <ThemeButton />
            </div>
          </div>
        </header>
      )}
      <div className="content">
        <StatusArea />
        <main id="main">{children}</main>
      </div>
    </div>
  );
  return signedIn ? <RepositoriesProvider>{frame}</RepositoriesProvider> : frame;
}
