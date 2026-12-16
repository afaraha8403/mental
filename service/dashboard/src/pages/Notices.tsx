import { useState } from 'react';
import { api, type Notice } from '../api';
import { formatTime, useAction } from '../hooks';
import { Link } from '../router';
import { useSession } from '../session';
import { Badge, LiveNotice, Section } from '../ui';

/** Kinds that may mean someone else got in. They stand out until read. */
const SECURITY_KINDS = new Set(['device.approved_by_device', 'device.approved_in_browser', 'account.recovered', 'device.cloned', 'passkey.counter_regression', 'account.merge_requested', 'account.merged', 'github.linked']);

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
  const platform = str(d.platform);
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
      return 'Every device on your account was revoked. Each machine must run mental login again.';
    case 'account.recovered':
      return 'Someone signed in with your recovery code.';
    case 'email.added':
      return `${str(d.email) ? `The address ${str(d.email)} was` : 'An email address was'} added to your account.`;
    case 'email.claim_attempt':
      return `${str(d.email) ? `Someone tried to add ${str(d.email)}` : 'Someone tried to add an address'}, which already belongs to your account.`;
    case 'device.cloned':
      return `${device ? `“${device}”: ` : ''}This device's credentials were copied to another machine; both were signed out. Run mental login on your devices.`;
    case 'passkey.added':
      return `${str(d.name) ? `The passkey “${str(d.name)}” was` : 'A passkey was'} added to your account.`;
    case 'passkey.removed':
      return `${str(d.name) ? `The passkey “${str(d.name)}” was` : 'A passkey was'} removed from your account.`;
    case 'passkey.counter_regression':
      return `A sign-in with ${str(d.name) ? `your passkey “${str(d.name)}”` : 'one of your passkeys'} was refused because its counter went backwards. The passkey may have been copied.`;
    case 'account.merge_requested':
      return `${str(d.requested_by) ? `The account ${str(d.requested_by)}` : 'Another account'} asked to merge this account into it. Nothing changes unless someone confirms the link that was mailed to you.`;
    case 'account.merged':
      return `${str(d.merged_account_id) ? 'Another account was' : 'An account was'} merged into this one: ${Number(d.devices ?? 0)} device(s), ${Number(d.projects ?? 0)} project(s) and ${Array.isArray(d.emails) ? d.emails.length : 0} address(es) now belong here.`;
    case 'github.linked':
      return `${str(d.login) ? `The GitHub user @${str(d.login)} was` : 'A GitHub user was'} linked to your account. You can now sign in with GitHub.`;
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
        Run <code>mental login</code> on each of your devices. If you did not copy the credentials yourself, treat the
        other machine as hostile and generate a new recovery code in Settings → Sign-in & security.
      </>
    );
  if (n.kind === 'account.merged')
    return (
      <>
        If you did not merge these accounts, sign out of every browser, <Link to="/devices">revoke your devices</Link> and generate a new recovery code in Settings → Sign-in & security.
      </>
    );
  if (n.kind === 'account.merge_requested')
    return <>If you did not expect this, ignore the mail: nothing changes unless its link is confirmed by someone signed in to the other account.</>;
  if (n.kind === 'github.linked')
    return <>If you did not link it, sign out of every browser in Settings → Sign-in & security and contact support to remove it.</>;
  if (n.kind === 'passkey.counter_regression')
    return <>Remove that passkey in Settings → Sign-in & security and add a new one. If you did not copy it, generate a new recovery code in Settings → Sign-in & security too.</>;
  return (
    <>
      If this wasn’t you, <Link to="/devices">revoke the device</Link> and generate a new recovery code in Settings → Sign-in & security.
    </>
  );
}

/**
 * One row of the status area while an unread security notice exists. It is the red alarm, unless every
 * unread security notice is a device this browser session approved: then it is a calm line with a review link.
 */
export function SecurityNoticeBanner({ notices }: { notices: Notice[] }) {
  const open = notices.filter((n) => !n.read && isSecurityNotice(n));
  if (open.length === 0) return null;
  if (open.every(isOwnApproval)) {
    const names = open.map((n) => str(n.detail.device_name) || str(n.detail.name)).filter(Boolean);
    const what = open.length === 1 ? (names[0] ? `New computer ${names[0]} connected` : 'A new computer connected') : `${open.length} new computers connected`;
    return (
      <section className="calm" aria-label="New computer">
        <p>
          {what} from this browser. Not you? <Link to="/settings/security#notices">Review</Link>
        </p>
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

  async function markRead(n: Notice) {
    setDone('');
    if (await run(() => api.markNoticeRead(n.id), 'We could not mark that notice as read. Try again.')) {
      setDone('Marked as read.');
      await refresh();
    }
  }

  return (
    <Section title="Notices" id="notices">
      <LiveNotice message={done} />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notices.length === 0 ? (
        <p>Nothing to report.</p>
      ) : (
        <ul className="list">
          {notices.map((n) => (
            <li key={n.id} className={`item${isSecurityNotice(n) && !n.read && !isOwnApproval(n) ? ' security' : ''}`}>
              <p>
                {isSecurityNotice(n) && !n.read && (isOwnApproval(n) ? <Badge>From this browser</Badge> : <Badge tone="danger">Security</Badge>)} {noticeText(n)}
              </p>
              {isSecurityNotice(n) && !n.read && !isOwnApproval(n) && (
                <p role="note" className="warning">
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
                  className="btn secondary"
                  aria-label={`Mark as read: ${noticeText(n)}`}
                  disabled={busy}
                  onClick={() => void markRead(n)}
                >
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
