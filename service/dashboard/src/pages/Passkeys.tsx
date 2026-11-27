import { useState, type FormEvent } from 'react';
import { api, ApiError, type Passkey } from '../api';
import { describeError, formatTime, useAction, useLoad } from '../hooks';
import { ceremonyCancelled, addPasskey, passkeysAvailable } from '../passkeys';
import { useSession } from '../session';
import { Confirm } from '../widgets';

const LOAD_ERROR = 'We could not load your passkeys.';
const NAME_ERROR = 'Enter a name of 64 characters or fewer.';

const validName = (name: string) => name.trim().length >= 1 && name.trim().length <= 64;

function PasskeyRow({ passkey, onChanged }: { passkey: Passkey; onChanged: (message: string) => void }) {
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view');
  const [name, setName] = useState(passkey.name);
  const [invalid, setInvalid] = useState('');
  const action = useAction();

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!validName(name)) {
      setInvalid(NAME_ERROR);
      return;
    }
    setInvalid('');
    const next = name.trim();
    if (await action.run(() => api.renamePasskey(passkey.id, next), 'We could not rename that passkey. Try again.')) {
      setMode('view');
      onChanged(`Renamed to ${next}.`);
    }
  }

  async function remove() {
    if (await action.run(() => api.removePasskey(passkey.id), 'We could not remove that passkey. Try again.')) {
      onChanged(`Removed the passkey ${passkey.name}.`);
    }
  }

  const problem = invalid || action.error;
  return (
    <li className="item">
      {mode === 'rename' ? (
        <form onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor={`passkey-name-${passkey.id}`}>Passkey name</label>
            <input
              id={`passkey-name-${passkey.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              autoFocus
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? `passkey-err-${passkey.id}` : undefined}
            />
          </div>
          {problem && (
            <p id={`passkey-err-${passkey.id}`} role="alert" className="error">
              {problem}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn" disabled={action.busy}>
              Save
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setMode('view');
                setName(passkey.name);
                setInvalid('');
                action.setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <h3>{passkey.name}</h3>
          <p className="muted">
            Added <time dateTime={new Date(passkey.created_at).toISOString()}>{formatTime(passkey.created_at)}</time>
            {' · '}
            {passkey.last_used_at ? (
              <>
                Last used <time dateTime={new Date(passkey.last_used_at).toISOString()}>{formatTime(passkey.last_used_at)}</time>
              </>
            ) : (
              'Never used'
            )}
          </p>
          {problem && (
            <p role="alert" className="error">
              {problem}
            </p>
          )}
          {mode === 'remove' ? (
            <Confirm
              message={
                <>
                  Remove <strong>{passkey.name}</strong>? You can no longer sign in with it. Email sign-in and your
                  recovery code keep working.
                </>
              }
              confirmLabel="Yes, remove"
              busy={action.busy}
              onConfirm={() => void remove()}
              onCancel={() => setMode('view')}
            />
          ) : (
            <div className="actions">
              <button type="button" className="btn secondary" aria-label={`Rename ${passkey.name}`} onClick={() => setMode('rename')}>
                Rename
              </button>
              <button type="button" className="btn secondary" aria-label={`Remove ${passkey.name}`} onClick={() => setMode('remove')}>
                Remove
              </button>
            </div>
          )}
        </>
      )}
    </li>
  );
}

/** Account → Passkeys: list, add with a name, rename and remove. Passkeys sign in to the dashboard only; they never replace email or the recovery code. */
export function Passkeys() {
  const { expire } = useSession();
  const [state, reload] = useLoad(api.passkeys, LOAD_ERROR);
  const [name, setName] = useState('');
  const [invalid, setInvalid] = useState('');
  const [message, setMessage] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const available = passkeysAvailable();

  async function add(e: FormEvent) {
    e.preventDefault();
    setMessage('');
    setError('');
    if (!validName(name)) {
      setInvalid(NAME_ERROR);
      return;
    }
    setInvalid('');
    const next = name.trim();
    setAdding(true);
    try {
      await addPasskey(next);
      setName('');
      setMessage(`Added the passkey ${next}.`);
      reload();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else if (ceremonyCancelled(err)) setError('The passkey prompt was closed. Nothing was added.');
      else if (err instanceof ApiError && err.status === 409) setError('That passkey is already registered, or you have reached the limit of 20 passkeys.');
      else setError(describeError(err, 'We could not add that passkey. Try again.'));
    } finally {
      setAdding(false);
    }
  }

  function changed(done: string) {
    setMessage(done);
    reload();
  }

  const problem = invalid || error;
  return (
    <div className="item" id="passkeys" aria-labelledby="passkeys-heading">
      <h2 id="passkeys-heading">Passkeys</h2>
      <p>
        Sign in to this dashboard with your fingerprint, face, screen lock or a security key instead of an email link.
        Passkeys do not replace email recovery or your recovery code.
      </p>
      <p role="status" className={message ? 'notice' : 'sr-only'}>
        {message}
      </p>
      {state.status === 'loading' && <p role="status">Loading passkeys…</p>}
      {state.status === 'error' && (
        <p role="alert" className="error">
          {state.message}{' '}
          <button type="button" className="linklike" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {state.status === 'ready' &&
        (state.data.length === 0 ? (
          <p>You have no passkeys yet.</p>
        ) : (
          <ul className="list">
            {state.data.map((p) => (
              <PasskeyRow key={p.id} passkey={p} onChanged={changed} />
            ))}
          </ul>
        ))}
      {available ? (
        <form onSubmit={add} noValidate>
          <div className="field">
            <label htmlFor="passkey-new-name">Name for the new passkey</label>
            <input
              id="passkey-new-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              placeholder="For example, MacBook"
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'passkey-new-error' : undefined}
            />
          </div>
          {problem && (
            <p id="passkey-new-error" role="alert" className="error">
              {problem}
            </p>
          )}
          <button type="submit" className="btn secondary" disabled={adding}>
            {adding ? 'Waiting for your passkey…' : 'Add a passkey'}
          </button>
        </form>
      ) : (
        <p className="muted">
          This browser cannot create passkeys. Open this page in a browser that supports them to add one.
        </p>
      )}
    </div>
  );
}
