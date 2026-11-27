import { useState, type FormEvent } from 'react';
import { api, ApiError, type Me } from '../api';
import { describeError, useAction } from '../hooks';
import { useSession } from '../session';
import { Confirm, RecoveryCodeSave } from '../widgets';

type EmailRow = Me['account']['emails'][number];

/** Email addresses: add, resend, make primary, remove. */
export function Emails({ emails }: { emails: EmailRow[] }) {
  const { refresh } = useSession();
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState('');
  const [message, setMessage] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const add = useAction();
  const manage = useAction();
  const verified = emails.filter((m) => m.verified_at !== null);

  // The server answers the same whether or not the address belongs to someone else, so the page
  // says the same thing too: it never confirms that mail was sent.
  async function sendLink(address: string): Promise<boolean> {
    setMessage('');
    const sent = await add.run(
      () => api.addEmail(address),
      (e) =>
        e instanceof ApiError && e.status === 400
          ? 'Enter a valid email address.'
          : describeError(e, 'We could not add that address. Try again.'),
    );
    if (sent) {
      setMessage('Check that inbox for a link to verify the address. It works once and expires in 15 minutes.');
      await refresh();
    }
    return sent;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const value = email.trim();
    const problem = /^\S+@\S+$/.test(value) ? '' : 'Enter an email address.';
    setInvalid(problem);
    if (problem) return;
    if (await sendLink(value)) setEmail('');
  }

  async function act(call: () => Promise<unknown>, fallback: string, done: string) {
    setMessage('');
    if (await manage.run(call, fallback)) {
      setRemoving(null);
      setMessage(done);
      await refresh();
    }
  }

  async function remove(address: string) {
    setMessage('');
    const ok = await manage.run(
      () => api.removeEmail(address),
      (e) =>
        e instanceof ApiError && e.code === 'last_email'
          ? 'You need at least one verified email address. Verify another before removing this one.'
          : describeError(e, 'We could not remove that address. Try again.'),
    );
    if (ok) {
      setRemoving(null);
      setMessage(`Removed ${address}.`);
      await refresh();
    }
  }

  const problem = invalid || add.error;
  return (
    <div className="item">
      <h2>Email addresses</h2>
      <p role="status" className={message ? 'notice' : 'sr-only'}>
        {message}
      </p>
      {manage.error && (
        <p role="alert" className="error">
          {manage.error}
        </p>
      )}
      <ul className="plain">
        {emails.map((m) => {
          const lastVerified = m.verified_at !== null && verified.length === 1;
          const hintId = `keep-${m.email}`;
          return (
            <li key={m.email} className="email-row">
              <p>
                {m.email} {m.is_primary && <span className="badge">Primary</span>}{' '}
                {m.verified_at !== null ? <span className="badge">Verified</span> : <span className="badge off">Not verified</span>}
              </p>
              <div className="actions">
                {m.verified_at === null && (
                  <button
                    type="button"
                    className="btn secondary"
                    aria-label={`Resend link to ${m.email}`}
                    disabled={add.busy}
                    onClick={() => void sendLink(m.email)}
                  >
                    Resend link
                  </button>
                )}
                {m.verified_at !== null && !m.is_primary && (
                  <button
                    type="button"
                    className="btn secondary"
                    aria-label={`Make ${m.email} primary`}
                    disabled={manage.busy}
                    onClick={() => void act(() => api.makePrimary(m.email), 'We could not change your primary address. Try again.', `${m.email} is now your primary address.`)}
                  >
                    Make primary
                  </button>
                )}
                <button
                  type="button"
                  className="btn secondary"
                  aria-label={`Remove ${m.email}`}
                  disabled={lastVerified || manage.busy}
                  aria-describedby={lastVerified ? hintId : undefined}
                  onClick={() => setRemoving(m.email)}
                >
                  Remove
                </button>
              </div>
              {lastVerified && (
                <p id={hintId} className="muted">
                  This is your only verified address, so it cannot be removed. Verify another one first.
                </p>
              )}
              {removing === m.email && (
                <Confirm
                  message={
                    <>
                      Remove <strong>{m.email}</strong> from your account? It can no longer sign in.
                    </>
                  }
                  confirmLabel="Yes, remove"
                  busy={manage.busy}
                  onConfirm={() => void remove(m.email)}
                  onCancel={() => setRemoving(null)}
                />
              )}
            </li>
          );
        })}
      </ul>
      <form onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="add-email">Add an email address</label>
          <input
            id="add-email"
            type="email"
            autoComplete="off"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? 'add-email-error' : undefined}
          />
        </div>
        {problem && (
          <p id="add-email-error" role="alert" className="error">
            {problem}
          </p>
        )}
        <button type="submit" className="btn secondary" disabled={add.busy}>
          {add.busy ? 'Sending…' : 'Add address'}
        </button>
      </form>
    </div>
  );
}

/** Recovery code status and regeneration. */
export function RecoveryCode({ has }: { has: boolean }) {
  const { refresh } = useSession();
  const [confirming, setConfirming] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  async function generate() {
    let code = '';
    if (await run(async () => (code = await api.regenerateRecoveryCode()), 'We could not generate a recovery code. Your old code still works. Try again.')) {
      setConfirming(false);
      setFresh(code);
    }
  }

  return (
    <div className="item">
      <h2>Recovery code</h2>
      <p>
        {has
          ? 'You have a recovery code. It signs you in once if you lose access to your email.'
          : 'You do not have a recovery code yet. Without one, losing your email means losing the account.'}
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {fresh ? (
        <div role="group" aria-label="Your new recovery code">
          <p>
            <strong>Your new recovery code.</strong> The old one no longer works.
          </p>
          <RecoveryCodeSave
            code={fresh}
            doneLabel="Done"
            onDone={() => {
              setFresh(null);
              void refresh();
            }}
          />
        </div>
      ) : confirming ? (
        <Confirm
          message="Generate a new recovery code? The old one stops working right away. The new one is shown once."
          confirmLabel="Generate a new code"
          busy={busy}
          onConfirm={() => void generate()}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <button type="button" className="btn secondary" onClick={() => setConfirming(true)}>
          {has ? 'Generate a new recovery code' : 'Generate a recovery code'}
        </button>
      )}
    </div>
  );
}
