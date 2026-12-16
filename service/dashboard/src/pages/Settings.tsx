import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../api';
import { describeError, useAction } from '../hooks';
import { useRouter } from '../router';
import { useSession } from '../session';
import { CopyBlock, LiveNotice, PageHeader, Section } from '../ui';
import { proMessage, RequestAccess, Tabs, teamNames } from '../widgets';
import { Emails, RecoveryCode } from './AccountSecurity';
import { MergeAccount } from './Merge';
import { NoticeList } from './Notices';
import { Passkeys } from './Passkeys';

const NAME_PATTERN = /^[A-Za-z0-9 ._-]{1,40}$/;

/** Validates a display name: 1 to 40 characters of letters, digits, space, dot, underscore or hyphen. */
export function validateDisplayName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Enter a name.';
  if (n.length > 40) return 'Use 40 characters or fewer.';
  if (!NAME_PATTERN.test(n)) return 'Use only letters, numbers, spaces, dots, underscores and hyphens.';
  return null;
}

function DisplayName({ current }: { current: string | null }) {
  const { refresh } = useSession();
  const [name, setName] = useState(current ?? '');
  const [invalid, setInvalid] = useState('');
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const problem = validateDisplayName(name);
    setInvalid(problem ?? '');
    if (problem) return;
    const next = name.trim();
    if (await run(() => api.setDisplayName(next), 'We could not save your name. Try again.')) {
      setName(next);
      setSaved(true);
      await refresh();
    }
  }

  const message = invalid || error;
  return (
    <Section
      title="Your name"
      description="Teammates see this name as your handle. Without one, your handle is the first part of your email address."
      form={{ onSubmit: save }}
    >
      <div className="field">
        <label htmlFor="display-name">Display name</label>
        <input
          id="display-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoComplete="nickname"
          aria-invalid={message ? true : undefined}
          aria-describedby={message ? 'display-name-error' : undefined}
        />
      </div>
      {message && (
        <p id="display-name-error" role="alert" className="error">
          {message}
        </p>
      )}
      <LiveNotice message={saved ? 'Name saved.' : ''} />
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Saving…' : 'Save name'}
      </button>
    </Section>
  );
}

/** Opens an address outside the dashboard. A function so tests can replace it. */
export const leaveFor = { assign: (url: string) => window.location.assign(url) };

function GitHubLink({ login }: { login: string | null }) {
  const { busy, error, run } = useAction();
  const [stale, setStale] = useState(false);

  async function link() {
    setStale(false);
    await run(
      async () => leaveFor.assign((await api.githubLinkStart()).url),
      (err) => {
        if (err instanceof ApiError && err.code === 'reauth_required') {
          setStale(true);
          return '';
        }
        return describeError(err, 'We could not start linking GitHub. Try again.');
      },
    );
  }

  if (login)
    return (
      <Section title="GitHub" description="You can sign in with GitHub. Mental reads your repository names, your permission on them, and your email address. Never your code.">
        <p>
          Linked as <strong>@{login}</strong>.
        </p>
      </Section>
    );
  return (
    <Section
      title="GitHub"
      description="Link GitHub to sign in with it from now on. Mental reads your repository names, your permission on them, and your email address. Never your code."
    >
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {stale && (
        <p role="alert" className="warning">
          For your safety, linking needs a sign-in from the last 15 minutes. Sign out, sign in again, then link GitHub.
        </p>
      )}
      <button type="button" className="btn" disabled={busy} onClick={() => void link()}>
        {busy ? 'Opening GitHub…' : 'Link GitHub'}
      </button>
    </Section>
  );
}

function LoginLink() {
  const [link, setLink] = useState('');
  const { busy, error, run } = useAction();
  async function create() {
    setLink('');
    await run(async () => setLink((await api.loginLink()).link), 'We could not create a link. Try again.');
  }
  return (
    <Section
      title="One-time sign-in link"
      description="Sign in on another browser without email. The link works once and expires in 15 minutes. It is shown only here, only now."
    >
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {link && (
        <div>
          <p role="note" className="warning">
            Anyone who holds this link can sign in to your account for the next 15 minutes. Do not share it.
          </p>
          <CopyBlock text={link} label="Copy sign-in link" />
        </div>
      )}
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void create()}>
        {busy ? 'Creating…' : 'Copy a one-time sign-in link'}
      </button>
    </Section>
  );
}

function SignOutEverywhere() {
  const { expire } = useSession();
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signOutEverywhere() {
    setBusy(true);
    setError('');
    try {
      await api.revokeAllSessions();
      expire();
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(describeError(err, 'We could not sign you out everywhere. Try again.'));
      setBusy(false);
    }
  }

  return (
    <Section title="Sessions" description="Sign out of every browser where you are signed in, including this one. Paired devices stay connected.">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void signOutEverywhere()}>
        {busy ? 'Signing out…' : 'Sign out everywhere'}
      </button>
    </Section>
  );
}

function DeleteAccount() {
  const { expire } = useSession();
  const { navigate } = useRouter();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function remove(e: FormEvent) {
    e.preventDefault();
    if (confirm !== 'DELETE') return;
    setBusy(true);
    setError('');
    try {
      await api.deleteAccount();
      expire();
      navigate('/?deleted=1', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(describeError(err, 'We could not delete your account. Nothing was deleted. Try again.'));
      setBusy(false);
    }
  }

  return (
    <Section
      title="Delete account"
      tone="danger"
      description="This permanently deletes your account, your devices and all synced project data. It cannot be undone. Local Mental notes on your computers are not touched."
    >
      <form onSubmit={remove} noValidate>
        <div className="field">
          <label htmlFor="confirm-delete">Type DELETE to confirm</label>
          <input
            id="confirm-delete"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" className="btn danger" disabled={busy || confirm !== 'DELETE'}>
          {busy ? 'Deleting…' : 'Delete my account'}
        </button>
      </form>
    </Section>
  );
}

function PlanSection({ me }: { me: Me }) {
  const teams = me.team_pro;
  return (
    <Section title="Plan">
      <p>{proMessage(me.pro)}</p>
      {me.pro.state !== 'active' && teams.length > 0 && (
        <p>
          Pro through {teamNames(teams)}. Projects of {teams.length === 1 ? 'that team' : 'those teams'} sync. Your own projects need Pro on your account.
        </p>
      )}
      {me.pro.state !== 'active' && teams.length === 0 && <RequestAccess request={me.access_request} />}
    </Section>
  );
}

/** The Settings sections, in tab order, with the URL each one lives at. */
export const SETTINGS_SECTIONS = [
  { id: 'profile', label: 'Profile', path: '/settings' },
  { id: 'security', label: 'Sign-in & security', path: '/settings/security' },
  { id: 'plan', label: 'Plan', path: '/settings/plan' },
  { id: 'data', label: 'Data', path: '/settings/data' },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id'];

/**
 * Where an old `/account` address now lives: `/account#notices` opens the security section,
 * `/account/<section>` opens that section and anything else opens Profile.
 */
export function legacyAccountTarget(path: string, hash: string): string {
  const sub = /^\/account\/([^/]+)$/.exec(path)?.[1];
  const section = SETTINGS_SECTIONS.find((s) => s.id === sub) ?? (hash === '#notices' ? SETTINGS_SECTIONS[1] : SETTINGS_SECTIONS[0]);
  return section.path + hash;
}

/** Account settings in four sections: Profile, Sign-in & security, Plan and Data. Each section has its own URL. */
export function SettingsPage({ me, section }: { me: Me; section: SettingsSection }) {
  const { navigate } = useRouter();

  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, [section]);

  const tabs = [
    {
      id: 'profile',
      label: 'Profile',
      content: <DisplayName current={me.account.display_name} />,
    },
    {
      id: 'security',
      label: 'Sign-in & security',
      content: (
        <>
          <GitHubLink login={me.github?.login ?? null} />
          <Emails emails={me.account.emails} />
          <Passkeys />
          <RecoveryCode has={me.has_recovery_code} />
          <SignOutEverywhere />
          <LoginLink />
          <NoticeList notices={me.notices} />
        </>
      ),
    },
    { id: 'plan', label: 'Plan', content: <PlanSection me={me} /> },
    {
      id: 'data',
      label: 'Data',
      content: (
        <>
          <Section
            title="Your data"
            description="Download everything Mental Pro holds for you: your projects and every record in them, as one JSON file. Large accounts take a moment to start downloading."
          >
            <a className="btn secondary" href={api.exportUrl} download>
              Export my data
            </a>
          </Section>
          <MergeAccount />
          <DeleteAccount />
        </>
      ),
    },
  ];

  return (
    <div className="page readable">
      <PageHeader title="Settings" description="Your name, sign-in methods, plan and data." />
      <Tabs
        label="Settings sections"
        tabs={tabs}
        selected={section}
        onSelect={(id) => navigate(SETTINGS_SECTIONS.find((s) => s.id === id)!.path)}
      />
    </div>
  );
}
