import { useState, type FormEvent } from 'react';
import { api, ApiError, type Device } from '../api';
import { describeError, formatTime, useLoad, usePageHeading } from '../hooks';
import { useSession } from '../session';

const LOAD_ERROR = 'We could not load your devices.';

/** Validates a device name: 1 to 64 characters after trimming. Returns an error message or null. */
export function validateName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Enter a name.';
  if (n.length > 64) return 'Use 64 characters or fewer.';
  return null;
}

function DeviceItem({ device, onChanged }: { device: Device; onChanged: () => void }) {
  const { expire } = useSession();
  const [mode, setMode] = useState<'view' | 'rename' | 'revoke'>('view');
  const [name, setName] = useState(device.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revoked = device.revoked_at !== null;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
      setMode('view');
      onChanged();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else setError(describeError(e, 'That did not work. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const problem = validateName(name);
    if (problem) {
      setError(problem);
      return;
    }
    const next = name.trim();
    if (next === device.name) {
      setMode('view');
      return;
    }
    void run(() => api.renameDevice(device.id, next));
  }

  return (
    <li className="item">
      {mode === 'rename' ? (
        <form onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor={`name-${device.id}`}>Device name</label>
            <input
              id={`name-${device.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `err-${device.id}` : undefined}
              autoFocus
            />
          </div>
          {error && (
            <p id={`err-${device.id}`} role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="btn" disabled={busy}>
              Save
            </button>
            <button
              type="button"
              className="btn secondary"
              onClick={() => {
                setMode('view');
                setName(device.name);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="item-head">
            <h2>{device.name}</h2>
            {revoked && <span className="badge off">Revoked</span>}
          </div>
          <dl className="facts compact">
            <dt>Platform</dt>
            <dd>{device.platform}</dd>
            <dt>Created</dt>
            <dd>
              <time dateTime={new Date(device.created_at).toISOString()}>{formatTime(device.created_at)}</time>
            </dd>
            {revoked && (
              <>
                <dt>Revoked</dt>
                <dd>
                  <time dateTime={new Date(device.revoked_at!).toISOString()}>{formatTime(device.revoked_at!)}</time>
                </dd>
              </>
            )}
          </dl>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {!revoked && mode === 'view' && (
            <div className="actions">
              <button type="button" className="btn secondary" onClick={() => setMode('rename')}>
                Rename<span className="sr-only"> {device.name}</span>
              </button>
              <button type="button" className="btn secondary" onClick={() => setMode('revoke')}>
                Revoke<span className="sr-only"> {device.name}</span>
              </button>
            </div>
          )}
          {mode === 'revoke' && (
            <div className="confirm" role="group" aria-label={`Confirm revoking ${device.name}`}>
              <p>
                Revoke <strong>{device.name}</strong>? It stops syncing right away and must run <code>mental login</code>{' '}
                again.
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() => run(() => api.revokeDevice(device.id))}
                >
                  Yes, revoke
                </button>
                <button type="button" className="btn secondary" onClick={() => setMode('view')}>
                  Keep it
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </li>
  );
}

/** Home page: the account's devices with rename and revoke. */
export function DevicesPage() {
  const heading = usePageHeading('Devices');
  const [load, reload] = useLoad(() => api.devices(), LOAD_ERROR);
  return (
    <section>
      <h1 ref={heading} tabIndex={-1}>
        Devices
      </h1>
      {load.status === 'loading' && <p role="status">Loading devices…</p>}
      {load.status === 'error' && (
        <div role="alert">
          <p className="error">{load.message}</p>
          <button type="button" className="btn secondary" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {load.status === 'ready' &&
        (load.data.devices.length === 0 ? (
          <p>
            No devices yet. Run <code>mental login</code> in a terminal to add one.
          </p>
        ) : (
          <ul className="list">
            {load.data.devices.map((d) => (
              <DeviceItem key={d.id} device={d} onChanged={reload} />
            ))}
          </ul>
        ))}
    </section>
  );
}
