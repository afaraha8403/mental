import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { describeError, setReturnTo, takeReturnTo, usePageHeading } from '../hooks';
import { Link, useRouter } from '../router';
import { useSession } from '../session';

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
    </section>
  );
}

/** Masks an address the way the server does: first character, `***`, then the domain. */
function maskEmail(email: string): string {
  return `${email.slice(0, 1)}***${email.slice(email.indexOf('@'))}`;
}

/** Landing page for the mailed link. Never submits by itself: mail scanners prefetch links. */
export function Verify() {
  const { search, navigate } = useRouter();
  const { state: session, refresh } = useSession();
  const token = new URLSearchParams(search).get('token') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'expired' | 'retry'>(token ? 'idle' : 'expired');
  const [masked, setMasked] = useState<string | null>(null);
  const heading = usePageHeading(state === 'expired' ? 'Link expired' : 'Confirm sign in');

  // Show whose account the link signs in to before the click, so a link an
  // attacker sent cannot silently swap the account this browser uses. The
  // lookup does not use the link up.
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .linkInfo(token)
      .then((r) => live && setMasked(r.email_masked))
      .catch((e) => {
        if (live && e instanceof ApiError && e.status === 401) setState('expired');
      });
    return () => {
      live = false;
    };
  }, [token]);

  const switching =
    masked !== null &&
    session.status === 'in' &&
    !session.me.account.emails.some((m) => maskEmail(m.email) === masked);

  async function confirm() {
    setState('busy');
    try {
      await api.verify(token);
      await refresh();
      navigate(takeReturnTo(), { replace: true });
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      setState(status === 0 || status >= 500 || status === 429 ? 'retry' : 'expired');
    }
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
