import { useState, type FormEvent } from 'react';
import { api, ApiError, type DeviceRequest, type JoinTarget } from '../api';
import { describeError, formatTime } from '../hooks';
import { useSession } from '../session';
import { Link } from '../router';
import { CopyBlock, Notice, PageHeader } from '../ui';

const STEP = 'Step 2 of 4: Connect this computer';

const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

/** Turns typed input into `XXXX-XXXX`, or null when it is not a valid user code. */
export function normalizeUserCode(raw: string): string | null {
  const letters = raw.replace(/[\s-]/g, '').toUpperCase();
  if (letters.length !== 8 || [...letters].some((c) => !ALPHABET.includes(c))) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function countryName(code: string | null): string {
  if (!code) return 'Unknown';
  try {
    const name = new Intl.DisplayNames(undefined, { type: 'region' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

type Phase =
  | { step: 'enter' }
  | { step: 'review'; code: string; request: DeviceRequest; viewerCountry: string | null; project: JoinTarget | null }
  | { step: 'done'; outcome: 'approved' | 'denied' };

/** Pairing page: the user types the code shown by `mental login`, then approves or denies. */
export function DevicePage() {
  const { state, expire, refresh } = useSession();
  const accountEmail =
    state.status === 'in'
      ? (state.me.account.emails.find((m) => m.is_primary) ?? state.me.account.emails[0])?.email
      : undefined;
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState<Phase>({ step: 'enter' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function lookup(e: FormEvent) {
    e.preventDefault();
    const code = normalizeUserCode(input);
    if (!code) {
      setError('That is not a valid code. It has 8 letters, like BCDF-GHJK.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { request, viewer_country, project } = await api.deviceRequest(code);
      setPhase({ step: 'review', code, request, viewerCountry: viewer_country, project });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else if (err instanceof ApiError && err.status === 404)
        setError('We could not find that code. It may have expired. Check it, or run `mental login` again.');
      else setError(describeError(err, 'Something went wrong. Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  }

  async function decide(outcome: 'approved' | 'denied') {
    if (phase.step !== 'review') return;
    setBusy(true);
    setError('');
    try {
      await (outcome === 'approved' ? api.approveDevice(phase.code) : api.denyDevice(phase.code));
      setPhase({ step: 'done', outcome });
      // An approval writes a notice; re-read the account so the status area shows it now, not after a reload.
      if (outcome === 'approved') void refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else if (err instanceof ApiError && err.status === 409)
        setError('This request was already handled. Run `mental login` again if you still need to sign in.');
      else setError(describeError(err, 'Something went wrong. Try again in a moment.'));
    } finally {
      setBusy(false);
    }
  }

  if (phase.step === 'done') {
    return (
      <section className="card narrow">
        <PageHeader crumb={phase.outcome === 'approved' ? STEP : undefined} title={phase.outcome === 'approved' ? 'Device approved' : 'Request denied'} />
        {phase.outcome === 'approved' ? (
          <>
            <Notice tone="success">You can go back to your terminal. It finishes signing in within a few seconds.</Notice>
            <h2>Next: sync a repository</h2>
            <p>Run this in the repository you want to sync. Its notes then show up on your other computers.</p>
            <CopyBlock text="mental sync" label="Copy sync command" />
          </>
        ) : (
          <p role="status">The device was not given access.</p>
        )}
        <div className="actions">
          {phase.outcome === 'approved' && (
            <Link to="/" className="btn">
              Go to Home
            </Link>
          )}
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setInput('');
              setPhase({ step: 'enter' });
            }}
          >
            Enter another code
          </button>
        </div>
      </section>
    );
  }

  if (phase.step === 'review') {
    const { request, viewerCountry, project } = phase;
    const countryDiffers = viewerCountry !== null && request.country !== null && viewerCountry !== request.country;
    const pending = request.status === 'pending' && request.expires_at > Date.now();
    return (
      <section className="card">
        <PageHeader crumb={STEP} title="Approve a device" />
        {accountEmail && (
          <p>
            Signed in as <strong>{accountEmail}</strong>. Approving gives this device access to this account.
          </p>
        )}
        {project && (
          <Notice>
            This device is joining the project <strong>{project.name}</strong>. Approving gives it access to that
            project.
          </Notice>
        )}
        <dl className="facts">
          <dt>Code</dt>
          <dd className="mono">{phase.code}</dd>
          <dt>Device name</dt>
          <dd>
            <span>{request.name}</span> <span className="muted">(chosen by the requesting machine, not verified)</span>
          </dd>
          <dt>Platform</dt>
          <dd>{request.platform}</dd>
          <dt>Network</dt>
          <dd className="mono">{request.ip_prefix}</dd>
          <dt>Country</dt>
          <dd>
            {countryName(request.country)}
            {countryDiffers && (
              <>
                {' '}
                <strong className="error">This differs from your browser's country ({countryName(viewerCountry)}).</strong>
              </>
            )}
          </dd>
          <dt>Expires</dt>
          <dd>
            <time dateTime={new Date(request.expires_at).toISOString()}>{formatTime(request.expires_at)}</time>
          </dd>
        </dl>
        {pending ? (
          <>
            <p className="warning" role="note">
              Only approve if you just ran <code>mental login</code> on this device yourself.
            </p>
            <p className="warning">
              This request came from another machine, not from this browser. If someone you do not know sent you
              this page or code, press Deny.
            </p>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="btn-group">
              <button type="button" className="btn" disabled={busy} onClick={() => decide('approved')}>
                Approve
              </button>
              <button type="button" className="btn danger" disabled={busy} onClick={() => decide('denied')}>
                Deny
              </button>
            </div>
          </>
        ) : (
          <p role="alert" className="error">
            {request.status === 'pending'
              ? 'This request has expired. Run `mental login` again.'
              : `This request was already ${request.status}.`}
          </p>
        )}
        <div className="actions">
          <button
            type="button"
            className="btn secondary"
            onClick={() => {
              setError('');
              setPhase({ step: 'enter' });
            }}
          >
            Use a different code
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <PageHeader crumb={STEP} title="Approve a device" />
      <p>
        Run <code>mental login</code> in your terminal, then type the code it shows. Approving gives that computer
        access to your Mental Pro account.
      </p>
      <form onSubmit={lookup} noValidate>
        <div className="field">
          <label htmlFor="user-code">Code from your terminal</label>
          <input
            id="user-code"
            className="mono code-input"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder="XXXX-XXXX"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'code-error' : undefined}
          />
        </div>
        {error && (
          <p id="code-error" role="alert" className="error">
            {error}
          </p>
        )}
        <button type="submit" className="btn" disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </section>
  );
}
