import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, type AccessRequest, type ProState } from './api';
import { formatDate, useAction } from './hooks';
import { useSession } from './session';
import { Badge, CopyButton } from './ui';

export interface TabSpec {
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * WAI-ARIA tabs: arrow keys move between tabs, only the active panel is rendered. `initial` names the tab that opens first.
 * A page that keeps the tab in its URL passes `selected` and `onSelect` to control it.
 */
export function Tabs({
  label,
  tabs,
  initial,
  selected,
  onSelect,
}: {
  label: string;
  tabs: TabSpec[];
  initial?: string;
  selected?: string;
  onSelect?: (id: string) => void;
}) {
  const base = useId();
  const [own, setOwn] = useState(initial ?? tabs[0]!.id);
  const active = selected ?? own;
  const setActive = (id: string) => {
    setOwn(id);
    onSelect?.(id);
  };
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const current = tabs.find((t) => t.id === active) ?? tabs[0]!;
  const first = useRef(true);

  // On a narrow screen the tab row scrolls sideways: keep the chosen tab in view.
  useEffect(() => {
    if (first.current) first.current = false;
    else refs.current[current.id]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current.id]);

  function onKey(e: KeyboardEvent, index: number) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (index + step + tabs.length) % tabs.length;
    if (!step && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const next = tabs[to]!;
    setActive(next.id);
    refs.current[next.id]?.focus();
  }

  return (
    <div className="tabs">
      <div role="tablist" aria-label={label}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.id}`}
            aria-selected={t.id === current.id}
            aria-controls={`${base}-panel-${t.id}`}
            tabIndex={t.id === current.id ? 0 : -1}
            onClick={() => setActive(t.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${base}-panel-${current.id}`} aria-labelledby={`${base}-tab-${current.id}`} tabIndex={0}>
        {current.content}
      </div>
    </div>
  );
}

/** Inline confirmation for a destructive action. Focus moves to the Cancel button so a stray Enter does nothing. */
export function Confirm({
  message,
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: {
  message: ReactNode;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="confirm" role="group" aria-label="Confirm">
      <p>{message}</p>
      <div className="actions">
        <button type="button" className="btn danger" disabled={busy} onClick={onConfirm}>
          {busy ? 'Working…' : confirmLabel}
        </button>
        <button type="button" className="btn secondary" autoFocus onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Plain-language Pro state for the account, with the date that matters. */
export function proMessage(pro: ProState): string {
  if (pro.state === 'active') {
    const source = pro.source === 'account' || pro.source === 'grant' ? 'preview grant' : pro.source === 'owner' ? 'through a team owner' : pro.source;
    const bits = [source, pro.ends_at ? `until ${formatDate(pro.ends_at)}` : null].filter(Boolean).join(', ');
    return bits ? `Pro is active (${bits}).` : 'Pro is active.';
  }
  if (pro.state === 'grace') {
    const ended = pro.ends_at ? ` on ${formatDate(pro.ends_at)}` : '';
    const until = pro.grace_until ? ` until ${formatDate(pro.grace_until)}` : '';
    return `Pro ended${ended}; syncing is read-only${until}.`;
  }
  return 'Pro is not active on this account. Pro syncs your Mental notes between your computers and your team.';
}

/**
 * The "Request access" button. Once a request is open it turns into a disabled "Access requested" with the date,
 * and a repeat request is not possible. The session is re-read after a request so every copy of the button agrees.
 */
export function RequestAccess({ request }: { request: AccessRequest | null }) {
  const { refresh } = useSession();
  const { busy, error, run } = useAction();
  const [sent, setSent] = useState(false);

  async function ask() {
    if (await run(() => api.requestAccess(), 'We could not send your request. Try again in a moment.')) {
      setSent(true);
      await refresh();
    }
  }

  if (request)
    return (
      <span className="request-state">
        <button type="button" className="btn secondary" disabled>
          Access requested
        </button>
        <span className="muted">Requested on {formatDate(request.created_at)}. The maintainer will review it.</span>
        {sent && (
          <span role="status" className="sr-only">
            Access requested.
          </span>
        )}
      </span>
    );
  return (
    <span className="request-state">
      <button type="button" className="btn" disabled={busy} onClick={() => void ask()}>
        {busy ? 'Requesting…' : 'Request access'}
      </button>
      {error && (
        <span role="alert" className="error">
          {error}
        </span>
      )}
    </span>
  );
}

/** "Acme", "Acme and Beta", "Acme, Beta and Gamma": the names of the teams that lend the account Pro. */
export function teamNames(teams: { name: string }[]): string {
  const names = teams.map((t) => t.name);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Account-level Pro line inside the status area. Static text, so it is not announced on each navigation.
 * Without Pro it also offers Request access, unless the page shows its own (`showRequest` false).
 * An account with no Pro of its own but in a team that has Pro reads "Pro through Acme" and offers no request.
 */
export function ProBanner({
  pro,
  request,
  showRequest = true,
  teamPro = [],
}: {
  pro: ProState;
  request: AccessRequest | null;
  showRequest?: boolean;
  teamPro?: { id: string; name: string }[];
}) {
  if (pro.state !== 'active' && teamPro.length > 0)
    return (
      <aside className="probanner active" aria-label="Pro status" data-pro="team">
        <Badge tone="ok">Pro</Badge>
        <span>
          Pro through {teamNames(teamPro)}. Projects of {teamPro.length === 1 ? 'that team' : 'those teams'} sync. Your own projects need Pro on your account.
        </span>
      </aside>
    );
  return (
    <aside className={`probanner ${pro.state}`} aria-label="Pro status" data-pro={pro.state}>
      <Badge tone={pro.state === 'active' ? 'ok' : 'warn'}>{pro.state === 'none' ? 'No Pro' : pro.state === 'grace' ? 'Pro ended' : 'Pro'}</Badge>
      <span>{proMessage(pro)}</span>
      {pro.state !== 'active' && showRequest && <RequestAccess request={request} />}
    </aside>
  );
}

/**
 * Shows a one-time recovery code with Copy and Download side by side and one button to continue.
 * Pressing it is the person's statement that the code is saved. Both ways to keep it announce their result.
 */
export function RecoveryCodeSave({ code, onDone, doneLabel = 'I saved it, continue' }: { code: string; onDone: () => void; doneLabel?: string }) {
  const [downloaded, setDownloaded] = useState('');

  function download() {
    const text = `Mental Pro recovery code\n\n${code}\n\nKeep this file private. The code signs in to your account once if you lose access to your email, then it is replaced.\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mental-pro-recovery-code.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloaded('Download started');
  }

  return (
    <div>
      <p role="note" className="warning">
        This code is shown once and is the only way back into your account if you lose access to your email, so keep it
        somewhere private.
      </p>
      <div className="copyblock">
        <code className="mono" aria-label="Recovery code">
          {code}
        </code>
      </div>
      <div className="btn-group">
        <CopyButton text={code} label="Copy recovery code" />
        <button type="button" className="btn secondary" onClick={download}>
          Download as .txt
        </button>
        <span role="status" className="copied">
          {downloaded}
        </span>
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={onDone}>
          {doneLabel}
        </button>
      </div>
    </div>
  );
}
