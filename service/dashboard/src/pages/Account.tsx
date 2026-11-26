import { useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../api';
import { describeError, formatTime, usePageHeading } from '../hooks';
import { useRouter } from '../router';
import { useSession } from '../session';

function planLabel(e: Me['entitlements'][number]): string {
  if (e.feature !== 'pro') return e.feature;
  const base = e.source === 'grant' ? 'Pro (preview)' : 'Pro';
  return e.ends_at ? `${base}, until ${formatTime(e.ends_at)}` : base;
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
