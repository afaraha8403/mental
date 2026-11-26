import { useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../api';
import { describeError, formatTime, useAction, usePageHeading } from '../hooks';
import { useRouter } from '../router';
import { useSession } from '../session';
import { CopyBlock } from '../widgets';

function planLabel(e: Me['entitlements'][number]): string {
  if (e.feature !== 'pro') return e.feature;
  const base = e.source === 'grant' ? 'Pro (preview)' : 'Pro';
  return e.ends_at ? `${base}, until ${formatTime(e.ends_at)}` : base;
}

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
    <form className="item" onSubmit={save} noValidate aria-labelledby="display-name-heading">
      <h2 id="display-name-heading">Your name</h2>
      <p>
        Teammates see this name as your handle. Without one, your handle is the first part of your email address.
      </p>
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
      <p role="status" className={saved ? 'notice' : 'sr-only'}>
        {saved ? 'Name saved.' : ''}
      </p>
      <button type="submit" className="btn" disabled={busy}>
        {busy ? 'Saving…' : 'Save name'}
      </button>
    </form>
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
    <div className="item">
      <h2>One-time sign-in link</h2>
      <p>
        Sign in on another browser without email. The link works once and expires in 15 minutes. It is shown only
        here, only now.
      </p>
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
    </div>
  );
}

/** Emails, plan and account deletion. */
export function AccountPage({ me }: { me: Me }) {
  const heading = usePageHeading('Account');
  const { expire } = useSession();
  const { navigate } = useRouter();
  const [confirm, setConfirm] = useState('');
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const now = Date.now();
  const active = me.entitlements.filter((e) => e.starts_at <= now && (e.ends_at === null || e.ends_at > now));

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

  async function signOutEverywhere() {
    setSigningOut(true);
    setSignOutError('');
    try {
      await api.revokeAllSessions();
      expire();
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setSignOutError(describeError(err, 'We could not sign you out everywhere. Try again.'));
      setSigningOut(false);
    }
  }

  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        Account
      </h1>

      <DisplayName current={me.account.display_name} />

      <div className="item">
        <h2>Email addresses</h2>
        <ul className="plain">
          {me.account.emails.map((m) => (
            <li key={m.email}>
              {m.email}{' '}
              {m.is_primary && <span className="badge">Primary</span>}{' '}
              {m.verified_at !== null && <span className="badge">Verified</span>}
            </li>
          ))}
        </ul>
      </div>

      <div className="item">
        <h2>Plan</h2>
        {active.length === 0 ? (
          <p>No active plan.</p>
        ) : (
          <ul className="plain">
            {active.map((e) => (
              <li key={`${e.feature}-${e.source}-${e.starts_at}`}>{planLabel(e)}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="item">
        <h2>Your data</h2>
        <p>
          Download everything Mental Pro holds for you: your projects and every record in them, as one JSON file.
          Large accounts take a moment to start downloading.
        </p>
        <a className="btn secondary" href={api.exportUrl} download>
          Export my data
        </a>
      </div>

      <LoginLink />

      <div className="item">
        <h2>Sessions</h2>
        <p>Sign out of every browser where you are signed in, including this one. Paired devices stay connected.</p>
        {signOutError && (
          <p role="alert" className="error">
            {signOutError}
          </p>
        )}
        <button type="button" className="btn secondary" disabled={signingOut} onClick={() => void signOutEverywhere()}>
          {signingOut ? 'Signing out…' : 'Sign out everywhere'}
        </button>
      </div>

      <div className="item danger-zone">
        <h2>Delete account</h2>
        <p>
          This permanently deletes your account, your devices and all synced project data. It cannot be undone. Local
          Mental notes on your computers are not touched.
        </p>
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
      </div>
    </section>
  );
}
