import { useState } from 'react';
import { api, type Notice } from '../api';
import { formatTime, useAction } from '../hooks';
import { emoji } from '../emoji';
import { icons } from '../icons';
import { Link } from '../router';
import { useSession } from '../session';
import { Badge, LiveNotice, Section } from '../ui';
import { platformName } from './Devices';

/** Kinds that may mean someone else got in. They stand out until read. */
const SECURITY_KINDS = new Set(['device.approved_by_device', 'device.approved_in_browser', 'device.cloned']);

export const isSecurityNotice = (n: Notice) => SECURITY_KINDS.has(n.kind);

/**
 * A device this very browser session approved. The person who did it already knows, so it is shown as
 * information, not as an alarm. A device approved by another device or another browser session is not.
 */
export const isOwnApproval = (n: Notice) => n.kind === 'device.approved_in_browser' && n.by_this_session;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One sentence for a notice. Detail fields are optional, so every sentence reads well without them. */
export function noticeText(n: Notice): string {
  const d = n.detail;
  const device = str(d.device_name) || str(d.name);
  const platform = platformName(str(d.platform));
  switch (n.kind) {
    case 'device.approved_by_device': {
      const by = str(d.approved_by_name) || str(d.approver_name);
      return `${device ? `The device “${device}”` : 'A new device'}${platform ? ` (${platform})` : ''} was approved${by ? ` by your device “${by}”` : ' from another of your devices'}.`;
    }
    case 'device.approved_in_browser': {
      const network = str(d.network);
      return `${device ? `The device “${device}”` : 'A new device'}${platform ? ` (${platform})` : ''} was approved from a signed-in browser${network ? ` on network ${network}${str(d.country) ? ` (${str(d.country)})` : ''}` : ''}.`;
    }
    case 'device.revoked_all':
      return 'Every device on your account was revoked. Each machine must run mental auth login again.';
    case 'device.cloned':
      return `${device ? `“${device}”: ` : ''}This device's credentials were copied to another machine; both were signed out. Run mental auth login on your devices.`;
    case 'team.on':
      return `Team sync was turned on for ${str(d.repository) || 'a repository'} that you administer. Nobody shares notes there before they join.`;
    case 'team.removed':
      return `An admin removed you from the team sync of ${str(d.repository) || 'a repository'}. Your own notes stay yours.`;
    case 'pro.lapsed':
      return 'Pro ended on your account. Syncing is read-only for a limited time.';
    default:
      return n.kind || 'Account notice';
  }
}

/** What to do about an unread security notice. */
function securityAdvice(n: Notice) {
  if (n.kind === 'device.cloned')
    return (
      <>
        Run <code>mental auth login</code> on each of your devices. If you did not copy the credentials yourself, treat the
        other machine as hostile and check your GitHub account, because it signs in to Mental.
      </>
    );
  return (
    <>
      If this wasn’t you, <Link to="/devices">revoke the device</Link> and <Link to="/settings/security">sign out everywhere</Link>. Then check your GitHub account, because it signs in to Mental.
    </>
  );
}

/**
 * One row of the status area while an unread security notice exists. It is the red alarm, unless every
 * unread security notice is a device this browser session approved: then it is a calm line with a review link.
 */
export function SecurityNoticeBanner({ notices }: { notices: Notice[] }) {
  const { refresh } = useSession();
  const { busy, error, run } = useAction();
  const open = notices.filter((n) => !n.read && isSecurityNotice(n));
  if (open.length === 0) return null;
  if (open.every(isOwnApproval)) {
    const names = open.map((n) => str(n.detail.device_name) || str(n.detail.name)).filter(Boolean);
    const what = open.length === 1 ? (names[0] ? `New computer ${names[0]} connected` : 'A new computer connected') : `${open.length} new computers connected`;
    return (
      <section className="calm" aria-label="New computer">
        <p>
          {what} from this browser. Not you? <Link to="/settings/security#notices">Review</Link>
          {error && <span role="alert"> {error}</span>}
        </p>
        <button
          type="button"
          className="btn quiet small"
          disabled={busy}
          onClick={() => void run(() => Promise.all(open.map((n) => api.markNoticeRead(n.id))), 'We could not save that. Try again.').then((ok) => (ok ? refresh() : undefined))}
        >
          {icons.close}
          Dismiss
        </button>
      </section>
    );
  }
  return (
    <section className="prominent" aria-label="Security notices">
      <p>
        <strong>{open.length === 1 ? 'A security notice needs your attention.' : `${open.length} security notices need your attention.`}</strong>{' '}
        <Link to="/settings/security#notices">Review it in Settings</Link>
      </p>
    </section>
  );
}

/** The notice list with a mark-read button on each unread one. */
export function NoticeList({ notices }: { notices: Notice[] }) {
  const { refresh } = useSession();
  const [done, setDone] = useState('');
  const { busy, error, run } = useAction();

  const unread = notices.filter((n) => !n.read);

  async function markRead(...list: Notice[]) {
    setDone('');
    if (await run(() => Promise.all(list.map((n) => api.markNoticeRead(n.id))), 'We could not mark that notice as read. Try again.')) {
      setDone('Marked as read.');
      await refresh();
    }
  }

  return (
    <Section
      title="Notices"
      id="notices"
      icon={emoji.notice}
      action={
        unread.length > 1 && (
          <button type="button" className="btn quiet small" disabled={busy} onClick={() => void markRead(...unread)}>
            {icons.checkAll}
            Mark all {unread.length} as read
          </button>
        )
      }
    >
      <LiveNotice message={done} />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notices.length === 0 ? (
        <p>Nothing to report.</p>
      ) : (
        <ul className="list notices">
          {notices.map((n) => (
            <li key={n.id} className={`item${isSecurityNotice(n) && !n.read && !isOwnApproval(n) ? ' security' : ''}`}>
              <p>
                {isSecurityNotice(n) && !n.read && (isOwnApproval(n) ? <Badge>From this browser</Badge> : <Badge tone="danger">Security</Badge>)} {noticeText(n)}
              </p>
              {isSecurityNotice(n) && !n.read && (
                <p role="note" className={isOwnApproval(n) ? 'row-sub' : 'warning'}>
                  {securityAdvice(n)}
                </p>
              )}
              <p className="muted">
                <time dateTime={new Date(n.at).toISOString()}>{formatTime(n.at)}</time>
                {n.read && ' · Read'}
              </p>
              {!n.read && (
                <button
                  type="button"
                  className="btn secondary small"
                  aria-label={`Mark as read: ${noticeText(n)}`}
                  disabled={busy}
                  onClick={() => void markRead(n)}
                >
                  {icons.check}
                  Mark as read
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
