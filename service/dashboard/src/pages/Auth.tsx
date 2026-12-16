import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { describeError, setReturnTo, takeReturnTo, useLeaveWarning } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';
import { ceremonyCancelled, passkeysAvailable, signInWithPasskey } from '../passkeys';
import { Notice, PageHeader } from '../ui';
import { RecoveryCodeSave } from '../widgets';

/** Passkey button under the email form. Renders nothing when this browser has no WebAuthn. */
function PasskeySignIn() {
  const { refresh } = useSession();
  const { navigate } = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!passkeysAvailable()) return null;

  async function go() {
    setBusy(true);
    setError('');
    try {
      await signInWithPasskey();
    } catch (err) {
      // A 401 here means the passkey was refused, not that a session expired.
      if (ceremonyCancelled(err)) setError('The passkey prompt was closed. Try again, or use the email link.');
      else if (err instanceof ApiError && err.status === 401)
        setError('That passkey was not accepted. It may have been removed. Use the email link instead.');
      else setError(describeError(err, 'We could not sign you in with a passkey. Try again, or use the email link.'));
      setBusy(false);
      return;
    }
    await refresh();
    navigate(takeReturnTo(), { replace: true });
  }

  return (
    <div className="passkey-signin">
      <p className="or">or</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button type="button" className="btn secondary" disabled={busy} onClick={() => void go()}>
        {busy ? 'Waiting for your passkey…' : 'Sign in with a passkey'}
      </button>
    </div>
  );
}

/** Builds the server address that starts GitHub sign-in and returns to `returnTo` afterwards. */
export function githubStartUrl(returnTo: string): string {
  return `/auth/github/start?return_to=${encodeURIComponent(returnTo)}`;
}

/** "Continue with GitHub" link plus the one line that says what Mental reads from GitHub. */
export function GitHubSignIn({ returnTo }: { returnTo: string }) {
  return (
    <div className="github-signin">
      <div className="btn-group stretch">
        <a className="btn" href={githubStartUrl(returnTo)}>
          Continue with GitHub
        </a>
      </div>
      <p className="muted">Mental reads your repository names, your permission on them, and your email address. Never your code.</p>
    </div>
  );
}

/** GitHub sign-in first, then the email form that requests a magic link. */
export function SignIn({ returnToDevice }: { returnToDevice: boolean }) {
  const { search } = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const deleted = new URLSearchParams(search).has('deleted');

  useEffect(() => setReturnTo(returnToDevice ? '/device' : null), [returnToDevice]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!value) {
      setError('Enter your email address.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.login(value);
      setSent(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) setError('Enter a valid email address.');
      else if (err instanceof ApiError && err.status === 429)
        setError('Too many sign-in attempts. Wait a few minutes, then try again.');
      else setError(describeError(err, 'Something went wrong. Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <section className="card narrow">
        <PageHeader title="Check your email" />
        <p role="status">
          If that address can receive mail, a sign-in link is on its way. It works once and expires in 15 minutes.
        </p>
        <p className="muted">Nothing arrived? Check spam, or use a different address.</p>
        <div className="actions">
          <button type="button" className="btn secondary" onClick={() => setSent(false)}>
            Use a different email
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <PageHeader title="Sign in" />
      {deleted && <Notice tone="success">Your account and its data were deleted.</Notice>}
      {returnToDevice && <p className="muted">Sign in first, then approve your device.</p>}
      <GitHubSignIn returnTo={returnToDevice ? '/device' : '/'} />
      <h2 className="subhead">Signed up with email before?</h2>
      <p className="muted">Sign in with your email, then link GitHub in Settings. We email you a one-time link. No password.</p>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="email">Email address</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'email-error' : undefined}
          />
        </div>
        {error && (
          <p id="email-error" role="alert" className="error">
            {error}
          </p>
        )}
        <div className="btn-group stretch">
          <button type="submit" className="btn secondary" disabled={busy}>
            {busy ? 'Sending…' : 'Email me a link'}
          </button>
        </div>
      </form>
      <PasskeySignIn />
      <p className="muted">
        <Link to="/recover">Lost access to your email? Use a recovery code</Link>
      </p>
    </section>
  );
}

/** Landing page for the mailed link. Never submits by itself: mail scanners prefetch links. */
export function Verify() {
  const { search, navigate } = useRouter();
  const { refresh } = useSession();
  const token = new URLSearchParams(search).get('token') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'expired' | 'retry'>(token ? 'idle' : 'expired');
  const [masked, setMasked] = useState<string | null>(null);
  // Held in memory only: the code is shown once and never stored.
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  // null = no session in this browser, false = a different account, true = the same account.
  const [sameAccount, setSameAccount] = useState<boolean | null>(null);
  useLeaveWarning(recoveryCode !== null);

  // Show whose account the link signs in to before the click, so a link an
  // attacker sent cannot silently swap the account this browser uses. The
  // lookup does not use the link up.
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .linkInfo(token)
      .then((r) => {
        if (!live) return;
        setMasked(r.email_masked);
        setSameAccount(r.same_account);
      })
      .catch((e) => {
        if (live && e instanceof ApiError && e.status === 401) setState('expired');
      });
    return () => {
      live = false;
    };
  }, [token]);

  const switching = masked !== null && sameAccount === false;

  async function confirm() {
    setState('busy');
    try {
      const r = await api.verify(token);
      if (r.recovery_code) {
        setRecoveryCode(r.recovery_code);
        return;
      }
      await refresh();
      navigate(takeReturnTo(), { replace: true });
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      setState(status === 0 || status >= 500 || status === 429 ? 'retry' : 'expired');
    }
  }

  async function finish() {
    await refresh();
    navigate(takeReturnTo(), { replace: true });
  }

  if (recoveryCode) {
    return (
      <section className="card narrow">
        <PageHeader title="Save your recovery code" />
        <RecoveryCodeSave code={recoveryCode} onDone={() => void finish()} />
      </section>
    );
  }

  if (state === 'expired') {
    return (
      <section className="card narrow">
        <PageHeader title="Link expired" />
        <p role="alert">This link has expired or was already used.</p>
        <div className="actions">
          <Link to="/" className="btn">
            Back to sign in
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <PageHeader title="Confirm sign in" />
      {masked && (
        <p>
          This link signs you in as <strong>{masked}</strong>.
        </p>
      )}
      {switching && (
        <p role="note" className="warning">
          This browser is already signed in to a different account. Continuing switches this browser to {masked}. Only
          continue if you asked for this link yourself.
        </p>
      )}
      <p>Press the button to finish signing in to Mental Pro on this browser.</p>
      {state === 'retry' && (
        <p role="alert" className="error">
          We could not finish signing you in. Try again in a moment.
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={confirm} disabled={state === 'busy'}>
          {state === 'busy' ? 'Signing in…' : 'Sign in'}
        </button>
      </div>
    </section>
  );
}

/** Landing page for the "verify this address" mail. Never submits by itself: mail scanners prefetch links. */
export function VerifyEmail() {
  const { search } = useRouter();
  const token = new URLSearchParams(search).get('token') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'expired' | 'retry'>(token ? 'idle' : 'expired');

  async function confirm() {
    setState('busy');
    try {
      await api.verifyEmail(token);
      setState('done');
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      setState(status === 0 || status >= 500 || status === 429 ? 'retry' : 'expired');
    }
  }

  if (state === 'done') {
    return (
      <section className="card narrow">
        <PageHeader title="Email verified" />
        <p role="status">That address is now verified on your Mental Pro account.</p>
        <div className="actions">
          <Link to="/settings/security" className="btn">
            Go to your account
          </Link>
        </div>
      </section>
    );
  }
  if (state === 'expired') {
    return (
      <section className="card narrow">
        <PageHeader title="Link expired" />
        <p role="alert">This link has expired or was already used. Add the address again from your account to get a new one.</p>
        <div className="actions">
          <Link to="/settings/security" className="btn">
            Go to your account
          </Link>
        </div>
      </section>
    );
  }
  return (
    <section className="card narrow">
      <PageHeader title="Verify your email" />
      <p>Press the button to verify this address on your Mental Pro account.</p>
      {state === 'retry' && (
        <p role="alert" className="error">
          We could not verify the address. Try again in a moment.
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={() => void confirm()} disabled={state === 'busy'}>
          {state === 'busy' ? 'Verifying…' : 'Verify email'}
        </button>
      </div>
    </section>
  );
}

/** Sign in with a recovery code when the email is lost. The code is replaced on use, so the new one must be saved. */
export function Recover() {
  const { refresh } = useSession();
  const { navigate } = useRouter();
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useLeaveWarning(fresh !== null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = code.trim();
    if (!value) {
      setInvalid('Enter your recovery code.');
      return;
    }
    setInvalid('');
    setBusy(true);
    setError('');
    try {
      setFresh(await api.recover(value));
    } catch (err) {
      // A 401 here means a bad code, not an expired session, so useAction's session handling does not apply.
      setError(
        err instanceof ApiError && (err.status === 401 || err.status === 400 || err.status === 403)
          ? 'That recovery code is not valid, or it was already used.'
          : describeError(err, 'Something went wrong. Try again in a moment.'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    await refresh();
    navigate('/', { replace: true });
  }

  if (fresh) {
    return (
      <section className="card narrow">
        <PageHeader title="Save your new recovery code" />
        <p>You are signed in. The code you just used no longer works. This is its replacement.</p>
        <RecoveryCodeSave code={fresh} onDone={() => void finish()} />
      </section>
    );
  }

  const message = invalid || error;
  return (
    <section className="card narrow">
      <PageHeader title="Use a recovery code" />
      <p className="muted">
        Lost access to your email? Enter the recovery code you saved. We tell every address on the account that it was
        used.
      </p>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="recovery-code">Recovery code</label>
          <input
            id="recovery-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-invalid={message ? true : undefined}
            aria-describedby={message ? 'recovery-error' : undefined}
          />
        </div>
        {message && (
          <p id="recovery-error" role="alert" className="error">
            {message}
          </p>
        )}
        <div className="btn-group stretch">
          <button type="submit" className="btn" disabled={busy}>
            {busy ? 'Checking…' : 'Sign in with code'}
          </button>
        </div>
      </form>
      <p className="muted">
        <Link to="/">Back to email sign in</Link>
      </p>
    </section>
  );
}

const GITHUB_ERRORS: Record<string, { title: string; text: string }> = {
  github_unavailable: {
    title: 'GitHub did not answer',
    text: 'We could not reach GitHub to finish signing you in. Wait a minute, then try again.',
  },
  state_invalid: {
    title: 'This sign-in expired',
    text: 'The sign-in started too long ago, in another browser, or was already used. Start again from this browser.',
  },
  denied: {
    title: 'GitHub sign-in cancelled',
    text: 'You did not authorize Mental on GitHub, so nothing changed. Start again when you are ready.',
  },
  github_email_unverified: {
    title: 'GitHub has no verified email for you',
    text: 'Mental needs a verified, primary email address on your GitHub account for security notices. Verify one in your GitHub email settings, then try again.',
  },
  email_in_use: {
    title: 'You already have a Mental account',
    text: 'Your GitHub email address belongs to an existing Mental account. Sign in with that email, then link GitHub in Settings → Sign-in & security. We emailed that address about this attempt.',
  },
  use_link: {
    title: 'Link GitHub from Settings',
    text: 'You are already signed in to Mental with another account. To add GitHub to it, use Link GitHub in Settings → Sign-in & security.',
  },
  account_unavailable: {
    title: 'This account is not available',
    text: 'The Mental account linked to this GitHub user was deleted or is being merged. Contact support if this is unexpected.',
  },
  link_session_changed: {
    title: 'Your session changed',
    text: 'You signed out or switched accounts while GitHub was open, so we did not link it. Sign in again and retry from Settings.',
  },
  github_in_use: {
    title: 'This GitHub user belongs to another account',
    text: 'The GitHub user you chose is already linked to a different Mental account. Sign in to that account instead, or choose another GitHub user.',
  },
  already_linked: {
    title: 'GitHub is already linked',
    text: 'This Mental account already has a GitHub user. One account links one GitHub user.',
  },
};

const MASKED_EMAIL = /^.\*\*\*@[^\s<>]{1,253}$/;

/** Landing page for a GitHub sign-in or link that did not finish. The server sends `?error=<code>`. */
export function GitHubDone() {
  const { search } = useRouter();
  const params = new URLSearchParams(search);
  const code = params.get('error') ?? '';
  const other = params.get('other') ?? '';
  const known = GITHUB_ERRORS[code] ?? {
    title: 'GitHub sign-in did not finish',
    text: 'Something went wrong. Start again from this browser.',
  };
  return (
    <section className="card narrow">
      <PageHeader title={known.title} />
      <p role="alert">{known.text}</p>
      {code === 'github_in_use' && MASKED_EMAIL.test(other) && <p className="muted">That account uses {other}.</p>}
      <div className="actions">
        <Link to="/" className="btn">
          Back to Mental
        </Link>
      </div>
    </section>
  );
}
