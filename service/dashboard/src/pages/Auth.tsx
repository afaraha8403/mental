import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { describeError, setReturnTo, takeReturnTo, useLeaveWarning, usePageHeading } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';
import { ceremonyCancelled, passkeysAvailable, signInWithPasskey } from '../passkeys';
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
      <p className="muted">Or sign in without email:</p>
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

/** Email form that requests a magic link. */
export function SignIn({ returnToDevice }: { returnToDevice: boolean }) {
  const { search } = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const heading = usePageHeading(sent ? 'Check your email' : 'Sign in');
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
        <h1 ref={heading} tabIndex={-1}>
          Check your email
        </h1>
        <p role="status">
          If that address can receive mail, a sign-in link is on its way. It works once and expires in 15 minutes.
        </p>
        <p className="muted">Nothing arrived? Check spam, or use a different address.</p>
        <button type="button" className="btn secondary" onClick={() => setSent(false)}>
          Use a different email
        </button>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1 ref={heading} tabIndex={-1}>
        Sign in
      </h1>
      {deleted && (
        <p role="status" className="notice">
          Your account and its data were deleted.
        </p>
      )}
      {returnToDevice && <p className="muted">Sign in first, then approve your device.</p>}
      <p className="muted">We email you a one-time link. No password.</p>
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
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Sending…' : 'Email me a link'}
        </button>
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
  const heading = usePageHeading(recoveryCode ? 'Save your recovery code' : state === 'expired' ? 'Link expired' : 'Confirm sign in');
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
        <h1 ref={heading} tabIndex={-1}>
          Save your recovery code
        </h1>
        <p>You are signed in. Save this code before you continue.</p>
        <RecoveryCodeSave code={recoveryCode} onDone={() => void finish()} />
      </section>
    );
  }

  if (state === 'expired') {
    return (
      <section className="card narrow">
        <h1 ref={heading} tabIndex={-1}>
          Link expired
        </h1>
        <p role="alert">This link has expired or was already used.</p>
        <Link to="/" className="btn">
          Back to sign in
        </Link>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1 ref={heading} tabIndex={-1}>
        Confirm sign in
      </h1>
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
      <button type="button" className="btn" onClick={confirm} disabled={state === 'busy'}>
        {state === 'busy' ? 'Signing in…' : 'Sign in'}
      </button>
    </section>
  );
}

/** Landing page for the "verify this address" mail. Never submits by itself: mail scanners prefetch links. */
export function VerifyEmail() {
  const { search } = useRouter();
  const token = new URLSearchParams(search).get('token') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'expired' | 'retry'>(token ? 'idle' : 'expired');
  const heading = usePageHeading(state === 'done' ? 'Email verified' : state === 'expired' ? 'Link expired' : 'Verify your email');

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
        <h1 ref={heading} tabIndex={-1}>
          Email verified
        </h1>
        <p role="status">That address is now verified on your Mental Pro account.</p>
        <Link to="/account" className="btn">
          Go to your account
        </Link>
      </section>
    );
  }
  if (state === 'expired') {
    return (
      <section className="card narrow">
        <h1 ref={heading} tabIndex={-1}>
          Link expired
        </h1>
        <p role="alert">This link has expired or was already used. Add the address again from your account to get a new one.</p>
        <Link to="/account" className="btn">
          Go to your account
        </Link>
      </section>
    );
  }
  return (
    <section className="card narrow">
      <h1 ref={heading} tabIndex={-1}>
        Verify your email
      </h1>
      <p>Press the button to verify this address on your Mental Pro account.</p>
      {state === 'retry' && (
        <p role="alert" className="error">
          We could not verify the address. Try again in a moment.
        </p>
      )}
      <button type="button" className="btn" onClick={() => void confirm()} disabled={state === 'busy'}>
        {state === 'busy' ? 'Verifying…' : 'Verify email'}
      </button>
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
  const heading = usePageHeading(fresh ? 'Save your new recovery code' : 'Use a recovery code');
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
        <h1 ref={heading} tabIndex={-1}>
          Save your new recovery code
        </h1>
        <p>You are signed in. The code you just used no longer works. This is its replacement.</p>
        <RecoveryCodeSave code={fresh} onDone={() => void finish()} />
      </section>
    );
  }

  const message = invalid || error;
  return (
    <section className="card narrow">
      <h1 ref={heading} tabIndex={-1}>
        Use a recovery code
      </h1>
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
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Checking…' : 'Sign in with code'}
        </button>
      </form>
      <p className="muted">
        <Link to="/">Back to email sign in</Link>
      </p>
    </section>
  );
}
