import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { api, type Me, type Repository } from './api';
import { icons, Logo } from './icons';
import { SecurityNoticeBanner } from './pages/Notices';
import { Palette, type Command } from './Palette';
import { Avatar, AvatarStack, RepoPicture } from './people';
import { lastUsed } from './notes';
import { isSynced, placeId, repositoryPath, shortName } from './places';
import { RepositoriesProvider, useRepositories } from './repositories';
import { historyEntry, Link, useRouter } from './router';
import { accountLabel, useSession } from './session';
import { useTheme } from './theme';
import { Badge } from './ui';
import { ProBanner } from './widgets';

const NAV = [
  { to: '/', label: 'Home', icon: icons.home },
  { to: '/notes', label: 'Notes', icon: icons.notes },
  { to: '/repositories', label: 'Repositories', icon: icons.folder },
  { to: '/devices', label: 'Devices', icon: icons.laptop },
];
/** Most synced repositories in the sidebar. */
const PLACES = 14;

/** Pages with a list of notes, whose own search takes the / key. */
const HAS_SEARCH = /^\/notes$|^\/repositories\/[^/]+\/notes$/;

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
    <div role="region" aria-label="Account status" className="status-area">
      {!path.endsWith('/plan') && <ProBanner pro={state.me.pro} request={state.me.access_request} repositories={state.me.repository_pro} />}
      {path !== '/settings/security' && <SecurityNoticeBanner notices={state.me.notices} />}
    </div>
  );
}

/** The repositories that the person syncs, the last used first, with who works there now and how much is open. */
function Places() {
  const { load, home } = useRepositories();
  const { path } = useRouter();
  const news = home.status === 'ready' ? home.data : null;
  const about = new Map(news?.repositories.map((r) => [r.id, r]));
  const last = (r: Repository) => lastUsed(about.get(placeId(r)));
  const synced = load.status === 'ready' ? load.data.repositories.filter(isSynced).sort((a, b) => last(b) - last(a)) : [];
  if (synced.length === 0) return null;
  return (
    <nav className="places-nav" aria-label="Your repositories">
      <h2 className="overline">Repositories</h2>
      <ul>
        {synced.slice(0, PLACES).map((r) => {
          const id = placeId(r);
          const open = about.get(id)?.open ?? 0;
          return (
            <li key={id}>
              <Link to={repositoryPath(r)} title={r.name} aria-current={isCurrent(path, repositoryPath(r)) || isCurrent(path, `/repositories/${placeId(r)}`) ? 'page' : undefined}>
                <RepoPicture repository={r} size={22} />
                <span className="places-name">{shortName(r.name)}</span>
                <AvatarStack people={(news?.working ?? []).filter((w) => w.repository.id === id).map((w) => w.person)} size={18} />
                {open > 0 && (
                  <span className="count" title={`${open} open`}>
                    {open}
                    <span className="sr-only"> open</span>
                  </span>
                )}
              </Link>
            </li>
          );
        })}
        {synced.length > PLACES && (
          <li>
            <Link to="/repositories?show=synced">All {synced.length}</Link>
          </li>
        )}
      </ul>
    </nav>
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
        <Avatar src={me.github?.avatar ?? null} name={name ?? null} size={28} />
        <span className="account-label">{name}</span>
        {icons.chevronUp}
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
              {icons.settings}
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

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** The way around the app. From 64rem up it is a sidebar; below that a row at the top, with the pages in a bar at the bottom. */
function Side({ me, onFind }: { me: Me; onFind: () => void }) {
  const { path } = useRouter();
  return (
    <header className="side">
      <div className="side-top">
        <Brand />
        <button type="button" className="find" aria-keyshortcuts="Control+K Meta+K" onClick={onFind}>
          {icons.search}
          <span>Search or go to…</span>
          <kbd aria-hidden="true">{isMac ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
      </div>
      <nav className="nav" aria-label="Main">
        <ul>
          {NAV.map((n) => (
            <li key={n.to}>
              <Link to={n.to} aria-current={path === n.to ? 'page' : isCurrent(path, n.to) ? 'true' : undefined}>
                {n.icon}
                {n.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Places />
      <div className="side-foot">
        <Account me={me} />
        <ThemeButton />
      </div>
    </header>
  );
}

/** Ctrl K, Cmd K and / open the palette. On a page with a list of notes, / belongs to the search of that list. */
function usePaletteKeys(open: () => void) {
  const { path } = useRouter();
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      const typing = at?.closest('input, textarea, select, dialog, [contenteditable]');
      const isK = e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      const isSlash = e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing && !HAS_SEARCH.test(path);
      if ((!isK && !isSlash) || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      latest.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [path]);
}

/** How long a page may take to be as long as it was. */
const RESTORE_MS = 2000;

/** Starts each new page at its top, and puts Back and Forward where the person was. */
function useScrollMemory(stage: RefObject<HTMLElement | null>) {
  const { path } = useRouter();
  const tops = useRef(new Map<string, number>());
  useEffect(() => {
    // The stage scrolls on a wide screen, the document on a narrow one.
    const box = stage.current!;
    const top = () => box.scrollTop + document.documentElement.scrollTop;
    const go = (to: number) => {
      box.scrollTop = to;
      document.documentElement.scrollTop = to;
    };
    const to = tops.current.get(historyEntry()) ?? 0;
    const until = Date.now() + RESTORE_MS;
    let frame = 0;
    const save = () => {
      if (!frame) tops.current.set(historyEntry(), top());
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const restore = () => {
      go(to);
      frame = Math.abs(top() - to) > 1 && Date.now() < until ? requestAnimationFrame(restore) : 0;
    };
    restore();
    const byHand = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
    for (const name of byHand) window.addEventListener(name, stop, { passive: true });
    document.addEventListener('scroll', save, { capture: true, passive: true });
    return () => {
      stop();
      for (const name of byHand) window.removeEventListener(name, stop);
      document.removeEventListener('scroll', save, { capture: true });
    };
  }, [path, stage]);
  useEffect(() => {
    window.history.scrollRestoration = 'manual';
  }, []);
}

/** The frame of a signed-in person: the sidebar, and a stage that holds the page and scrolls on its own on a wide screen. */
function Workspace({ me, children }: { me: Me; children: ReactNode }) {
  const { path, navigate } = useRouter();
  const [finding, setFinding] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const stage = useRef<HTMLDivElement>(null);
  usePaletteKeys(() => setFinding(true));
  useScrollMemory(stage);
  const commands: Command[] = [
    ...NAV.map((n) => ({ label: n.label, icon: n.icon, run: () => navigate(n.to) })),
    { label: 'What needs an answer', also: 'open attention decision', icon: icons.bell, run: () => navigate('/notes?status=open') },
    { label: 'Board of decisions and attention', also: 'status kanban', icon: icons.board, run: () => navigate('/notes?view=board') },
    { label: 'Connect a computer', also: 'device code login', icon: icons.key, run: () => navigate('/device') },
    { label: 'Settings', also: 'profile name plan data security', icon: icons.settings, run: () => navigate('/settings') },
    { label: theme === 'dark' ? 'Use the light theme' : 'Use the dark theme', also: 'dark light mode colour', icon: theme === 'dark' ? icons.sun : icons.moon, run: toggleTheme },
  ];
  return (
    <>
      <Side me={me} onFind={() => setFinding(true)} />
      <div className="stage" ref={stage}>
        <StatusArea />
        <main id="main" tabIndex={-1}>
          {children}
        </main>
      </div>
      {finding && <Palette commands={commands} onClose={() => setFinding(false)} />}
    </>
  );
}

/** The page frame: skip link, navigation, one status area and the `main` landmark. */
export function Shell({ children }: { children: ReactNode }) {
  const { state } = useSession();
  const skip = (
    <a className="skip" href="#main">
      Skip to content
    </a>
  );
  if (state.status === 'in')
    return (
      <RepositoriesProvider>
        <div className="shell workspace">
          {skip}
          <Workspace me={state.me}>{children}</Workspace>
        </div>
      </RepositoriesProvider>
    );
  return (
    <div className="shell">
      {skip}
      <header className="front">
        <Brand />
        <a className="front-link" href={DOCS}>
          Docs
        </a>
        <ThemeButton />
      </header>
      <main id="main">{children}</main>
    </div>
  );
}
