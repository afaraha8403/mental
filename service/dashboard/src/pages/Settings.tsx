import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../api';
import { describeError, useAction } from '../hooks';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { Avatar } from '../people';
import { useRouter } from '../router';
import { useSession } from '../session';
import { Dialog, LiveNotice, PageHeader, Section } from '../ui';
import { proMessage, repositoryProMessage, RequestAccess, Tabs } from '../widgets';
import { NoticeList } from './Notices';

const NAME_PATTERN = /^[A-Za-z0-9 ._-]{1,40}$/;

/** Validates a display name: 1 to 40 characters of letters, digits, space, dot, underscore or hyphen. */
export function validateDisplayName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Enter a name.';
  if (n.length > 40) return 'Use 40 characters or fewer.';
  if (!NAME_PATTERN.test(n)) return 'Use only letters, numbers, spaces, dots, underscores and hyphens.';
  return null;
}

function DisplayName({ current, login }: { current: string | null; login: string | null }) {
  const { refresh } = useSession();
  const [name, setName] = useState(current ?? '');
  const [invalid, setInvalid] = useState('');
  const [saved, setSaved] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useAction();

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const problem = validateDisplayName(name);
    setInvalid(problem ?? '');
    if (problem) {
      field.current?.focus();
      return;
    }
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
      description={
        login
          ? `Your team sees your GitHub name, @${login}. You do not have to do anything here. Add a display name only if you want the Team page to show another name next to it.`
          : 'The Team page shows this name next to your GitHub name. Everywhere else your team sees your GitHub name.'
      }
      form={{ onSubmit: save }}
    >
      <div className="field">
        <label htmlFor="display-name">Display name (optional)</label>
        <input
          ref={field}
          id="display-name"
          value={name}
          placeholder={login ?? undefined}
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
      <button type="submit" className="btn" disabled={busy || !name.trim()}>
        {icons.check}
        {busy ? 'Saving…' : 'Save name'}
      </button>
    </Section>
  );
}

function GitHubIdentity({ me }: { me: Me }) {
  const email = (me.account.emails.find((m) => m.is_primary) ?? me.account.emails[0])?.email;
  return (
    <Section title="GitHub" icon={icons.github} description="GitHub is how you sign in. Mental reads your repository names, your permission on them, and your email address. It does not ask GitHub for your code.">
      <dl className="facts">
        {me.github && (
          <>
            <dt>Signed in as</dt>
            <dd>@{me.github.login}</dd>
          </>
        )}
        <dt>Email for notices</dt>
        <dd>{email ?? 'None'}</dd>
      </dl>
      <p className="muted">
        {email
          ? 'The address is the primary email of your GitHub user.'
          : 'Notices show only in this dashboard. To get them by email, verify a primary address on GitHub that is not a noreply address, then sign in again.'}
      </p>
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
    <Section title="Sessions" icon={emoji.device} description="Sign out of every browser where you are signed in, including this one. Paired devices stay connected.">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void signOutEverywhere()}>
        {icons.signOut}
        {busy ? 'Signing out…' : 'Sign out everywhere'}
      </button>
    </Section>
  );
}

function DeleteAccount() {
  const { expire } = useSession();
  const { navigate } = useRouter();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function close() {
    setOpen(false);
    setConfirm('');
    setError('');
  }

  async function remove(e: FormEvent) {
    e.preventDefault();
    if (confirm !== 'DELETE') return;
    setBusy(true);
    setError('');
    try {
      const { finished } = await api.deleteAccount();
      expire();
      navigate(finished ? '/?deleted=1' : '/?deleted=soon', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(describeError(err, 'We could not confirm that your account is deleted. Try again.'));
      setBusy(false);
    }
  }

  return (
    <Section
      title="Delete account"
      tone="danger"
      description="This permanently deletes your account, your devices and all synced project data. It cannot be undone. Local Mental notes on your computers are not touched."
    >
      <button type="button" className="btn secondary" onClick={() => setOpen(true)}>
        {icons.trash}
        Delete account
      </button>
      <Dialog open={open} title="Delete account" onClose={close}>
        <form onSubmit={remove} noValidate>
          <p>This cannot be undone. Export your data first if you want to keep a copy of what is on the server.</p>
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
          <div className="btn-group">
            <button type="submit" className="btn danger" disabled={busy || confirm !== 'DELETE'}>
              {icons.trash}
              {busy ? 'Deleting…' : 'Delete my account'}
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Keep it
            </button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function PlanSection({ me }: { me: Me }) {
  const lent = me.pro.state !== 'active' && me.repository_pro.length > 0;
  return (
    <Section title="Plan" icon={emoji.plan}>
      <p>{proMessage(me.pro)}</p>
      {lent && <p>{repositoryProMessage(me.repository_pro)}</p>}
      {me.pro.state !== 'active' && !lent && <RequestAccess request={me.access_request} />}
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

/** Who this account is, as teammates see it. */
function Identity({ me }: { me: Me }) {
  const email = (me.account.emails.find((m) => m.is_primary) ?? me.account.emails[0])?.email;
  return (
    <div className="identity">
      <Avatar src={me.github?.avatar ?? null} name={me.github?.login ?? email ?? null} size={64} />
      <div>
        <p className="identity-name">{me.account.display_name ?? me.github?.login ?? email}</p>
        {me.github && (
          <p className="muted">
            <a href={`https://github.com/${me.github.login}`} target="_blank" rel="noopener noreferrer">
              @{me.github.login}
            </a>
            . Your team sees this picture and name. Both come from GitHub.
          </p>
        )}
      </div>
    </div>
  );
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
      icon: emoji.person,
      content: (
        <div className="stack">
          <Identity me={me} />
          <DisplayName current={me.account.display_name} login={me.github?.login ?? null} />
        </div>
      ),
    },
    {
      id: 'security',
      label: 'Sign-in & security',
      icon: emoji.security,
      content: (
        <div className="stack">
          <GitHubIdentity me={me} />
          <SignOutEverywhere />
          <NoticeList notices={me.notices} />
        </div>
      ),
    },
    { id: 'plan', label: 'Plan', icon: emoji.plan, content: <PlanSection me={me} /> },
    {
      id: 'data',
      label: 'Data',
      icon: emoji.data,
      content: (
        <div className="stack">
          <Section
            title="Your data"
            description="Download everything Mental Pro holds for you: your projects and every record in them, as one JSON file. Large accounts take a moment to start downloading."
          >
            <a className="btn secondary" href={api.exportUrl} download>
              {icons.download}
              Export my data
            </a>
          </Section>
          <DeleteAccount />
        </div>
      ),
    },
  ];

  return (
    <div className="page readable">
      <PageHeader title="Settings" description="Your name, sign-in, plan and data." />
      <Tabs
        label="Settings sections"
        tabs={tabs}
        selected={section}
        onSelect={(id) => navigate(SETTINGS_SECTIONS.find((s) => s.id === id)!.path)}
      />
    </div>
  );
}
