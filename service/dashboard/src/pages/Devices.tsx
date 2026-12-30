import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type Device } from '../api';
import { describeError, formatAgo, formatDate, formatTime, useLoad } from '../hooks';
import { icons } from '../icons';
import { Link } from '../router';
import { useSession } from '../session';
import { Badge, Dialog, EmptyState, LiveNotice, LoadError, PageHeader, Section, Skeleton } from '../ui';

const LOAD_ERROR = 'We could not load your devices.';

/** Validates a device name: 1 to 64 characters after trimming. Returns an error message or null. */
export function validateName(name: string): string | null {
  const n = name.trim();
  if (n.length === 0) return 'Enter a name.';
  if (n.length > 64) return 'Use 64 characters or fewer.';
  return null;
}

const PLATFORMS: Record<string, string> = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };
/** The name of a platform as people know it. */
export const platformName = (platform: string) => PLATFORMS[platform] ?? platform;

function DeviceItem({ device, all, onChanged }: { device: Device; all: Device[]; onChanged: (message: string) => void }) {
  const { expire } = useSession();
  const [mode, setMode] = useState<'view' | 'rename' | 'revoke'>('view');
  const [name, setName] = useState(device.name);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revoked = device.revoked_at !== null;
  const field = useRef<HTMLInputElement>(null);
  const [also, setAlso] = useState<string[]>([]);
  const children = all.filter((d) => device.children.includes(d.id) && d.revoked_at === null);

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError('');
    try {
      await action();
      setMode('view');
      onChanged(message);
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
      field.current?.focus();
      return;
    }
    const next = name.trim();
    if (next === device.name) {
      setMode('view');
      return;
    }
    void run(() => api.renameDevice(device.id, next), `Renamed to ${next}.`);
  }

  return (
    <li className="item">
      {mode === 'rename' ? (
        <form onSubmit={save} noValidate>
          <div className="field">
            <label htmlFor={`name-${device.id}`}>Device name</label>
            <input
              ref={field}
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
              {icons.check}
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
          <div className="device-head">
            <span className={revoked ? 'device-icon off' : 'device-icon'}>{icons.laptop}</span>
            <div>
              <h2>{device.name}</h2>
              <p className="row-sub">
                {platformName(device.platform)} · {device.approved_by_name ? `approved by ${device.approved_by_name}` : 'approved in a browser'}
              </p>
            </div>
            <span className="row-badges">
              {device.cloned_at !== null && <Badge tone="danger">Credentials copied</Badge>}
              {revoked ? <Badge tone="danger">Revoked</Badge> : <Badge tone="ok">Connected</Badge>}
            </span>
          </div>
          <p className="row-sub">
            {revoked ? (
              <>
                Revoked <time dateTime={new Date(device.revoked_at!).toISOString()}>{formatTime(device.revoked_at!)}</time>
              </>
            ) : (
              <>
                {device.last_seen_at !== null && (
                  <span className="device-seen">
                    Last seen <time dateTime={new Date(device.last_seen_at).toISOString()}>{formatAgo(device.last_seen_at)}</time>
                  </span>
                )}
                Connected since <time dateTime={new Date(device.created_at).toISOString()}>{formatDate(device.created_at)}</time>
              </>
            )}
          </p>
          {device.cloned_at !== null && (
            <p role="note" className="warning">
              Its credentials were copied to another machine on{' '}
              <time dateTime={new Date(device.cloned_at).toISOString()}>{formatTime(device.cloned_at)}</time>, so it was
              signed out. Run <code>mental auth login</code> on this device.
            </p>
          )}
          {!revoked && (
            <div className="actions">
              <button type="button" className="btn secondary" onClick={() => setMode('rename')}>
                {icons.pencil}
                Rename<span className="sr-only"> {device.name}</span>
              </button>
              <button
                type="button"
                className="btn secondary"
                onClick={() => {
                  setAlso([]);
                  setError('');
                  setMode('revoke');
                }}
              >
                {icons.power}
                Revoke<span className="sr-only"> {device.name}</span>
              </button>
            </div>
          )}
          <Dialog open={mode === 'revoke'} title={`Revoke ${device.name}`} onClose={() => setMode('view')}>
            <p>
              It stops syncing right away and must run <code>mental auth login</code> again.
            </p>
            {children.length > 0 && (
              <fieldset className="field choice">
                <legend>This device approved these devices. Also revoke:</legend>
                {children.map((c) => (
                  <label key={c.id} className="radio">
                    <input
                      type="checkbox"
                      checked={also.includes(c.id)}
                      onChange={(e) => setAlso(e.target.checked ? [...also, c.id] : also.filter((x) => x !== c.id))}
                    />{' '}
                    {c.name} <span className="muted">({platformName(c.platform)})</span>
                  </label>
                ))}
                <p className="muted">Devices you leave unchecked stay connected.</p>
              </fieldset>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="btn-group">
              <button type="button" className="btn danger" disabled={busy} onClick={() => run(() => api.revokeDevice(device.id, also), `${device.name} is revoked.`)}>
                {icons.power}
                Yes, revoke
              </button>
              <button type="button" className="btn secondary" onClick={() => setMode('view')}>
                Keep it
              </button>
            </div>
          </Dialog>
        </>
      )}
    </li>
  );
}

const REVOKE_ALL = 'REVOKE ALL';

function RevokeAll({ onDone }: { onDone: () => void }) {
  const { expire } = useSession();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function close() {
    setOpen(false);
    setText('');
    setError('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (text !== REVOKE_ALL) return;
    setBusy(true);
    setError('');
    try {
      await api.revokeAllDevices();
      setDone(true);
      close();
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) expire();
      else setError(describeError(err, 'We could not revoke your devices. Try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Revoke all devices"
      tone="danger"
      description={
        <>
          Use this if you think a device or a copy of its credentials is no longer yours. Every device stops syncing at
          once, and every machine must run <code>mental auth login</code> again. Browser sign-ins are not affected.
        </>
      }
    >
      <LiveNotice message={done ? 'All devices were revoked.' : ''} />
      <button
        type="button"
        className="btn secondary"
        onClick={() => {
          setDone(false);
          setOpen(true);
        }}
      >
        {icons.power}
        Revoke all devices
      </button>
      <Dialog open={open} title="Revoke all devices" onClose={close}>
        <form onSubmit={submit} noValidate>
          <p>
            Every computer stops syncing at once, this one too. Each one must run <code>mental auth login</code> again.
          </p>
          <div className="field">
            <label htmlFor="confirm-revoke-all">Type {REVOKE_ALL} to confirm</label>
            <input
              id="confirm-revoke-all"
              value={text}
              onChange={(e) => setText(e.target.value)}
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
            <button type="submit" className="btn danger" disabled={busy || text !== REVOKE_ALL}>
              {icons.power}
              {busy ? 'Revoking…' : 'Revoke all devices'}
            </button>
            <button type="button" className="btn secondary" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function DeviceList({ devices, all, onChanged }: { devices: Device[]; all: Device[]; onChanged: (message: string) => void }) {
  return (
    <ul className="cards">
      {devices.map((d) => (
        <DeviceItem key={d.id} device={d} all={all} onChanged={onChanged} />
      ))}
    </ul>
  );
}

/** The account's devices with rename and revoke. */
export function DevicesPage() {
  const [load, reload] = useLoad(() => api.devices(), LOAD_ERROR);
  const [message, setMessage] = useState('');
  const changed = (text: string) => {
    setMessage(text);
    reload();
  };
  const all = load.status === 'ready' ? load.data.devices : [];
  const connected = all.filter((d) => d.revoked_at === null);
  const revoked = all.filter((d) => d.revoked_at !== null);
  return (
    <div className="page">
      <PageHeader
        title="Devices"
        actions={
          <Link to="/device" className="btn compact">
            {icons.key}
            <span>Enter a code</span>
          </Link>
        }
      />
      <div className="body">
      <p className="intro">
        The computers signed in to your account. To add one, run <code>mental auth login</code> on it, then enter its code here.
      </p>
      <LiveNotice message={message} />
      {load.status === 'loading' && <Skeleton label="Loading devices…" rows={3} />}
      {load.status === 'error' && <LoadError message={load.message} onRetry={reload} />}
      {load.status === 'ready' && all.length === 0 && (
        <EmptyState title="No devices yet" icon={icons.laptop}>
          Run <code>mental auth login</code> in a terminal. It shows a code. Enter it here to connect the computer.
        </EmptyState>
      )}
      {connected.length > 0 && <DeviceList devices={connected} all={all} onChanged={changed} />}
      {all.length > 0 && connected.length === 0 && <p>No computer is connected now.</p>}
      {revoked.length > 0 && (
        <details className="fold">
          <summary>
            {icons.chevronRight}
            {revoked.length} revoked
          </summary>
          <DeviceList devices={revoked} all={all} onChanged={changed} />
        </details>
      )}
      {all.length > 0 && <RevokeAll onDone={reload} />}
      </div>
    </div>
  );
}
