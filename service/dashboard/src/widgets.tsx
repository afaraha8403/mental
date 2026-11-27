import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ProState } from './api';
import { formatDate } from './hooks';

/** Copies `text` to the clipboard and announces "Copied" (or the failure) to screen readers. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied');
    } catch {
      setMessage('Copy failed. Select the text and copy it yourself.');
    }
  }
  return (
    <>
      <button type="button" className="btn secondary" onClick={() => void copy()}>
        {label}
      </button>
      <span role="status" className={message === 'Copied' ? 'copied' : 'error'}>
        {message}
      </span>
    </>
  );
}

/** A block of text (a command, a link) with its Copy button. */
export function CopyBlock({ text, label }: { text: string; label: string }) {
  return (
    <div className="copyblock">
      <code className="mono">{text}</code>
      <CopyButton text={text} label={label} />
    </div>
  );
}

export interface TabSpec {
  id: string;
  label: string;
  content: ReactNode;
}

/** WAI-ARIA tabs: arrow keys move between tabs, only the active panel is rendered. */
export function Tabs({ label, tabs }: { label: string; tabs: TabSpec[] }) {
  const base = useId();
  const [active, setActive] = useState(tabs[0]!.id);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const current = tabs.find((t) => t.id === active) ?? tabs[0]!;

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
  return 'Pro is not active on this account. Ask the maintainer for a preview grant.';
}

/** Account-level Pro badge shown on every signed-in page. Static text, so it is not announced on each navigation. */
export function ProBanner({ pro }: { pro: ProState }) {
  return (
    <aside className={`probanner ${pro.state}`} aria-label="Pro status" data-pro={pro.state}>
      <span className="badge">{pro.state === 'none' ? 'No Pro' : pro.state === 'grace' ? 'Pro ended' : 'Pro'}</span> {proMessage(pro)}
    </aside>
  );
}

/**
 * Shows a one-time recovery code and will not let the user continue until they tick "I saved it".
 * Copy and Download are the two ways to keep it; both announce their result.
 */
export function RecoveryCodeSave({ code, onDone, doneLabel = 'Continue' }: { code: string; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [downloaded, setDownloaded] = useState('');
  const box = useId();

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
        This code is shown once. If you lose access to your email, it is the only way back in. Anyone who holds it can
        sign in as you, so keep it somewhere private.
      </p>
      <div className="copyblock">
        <code className="mono" aria-label="Recovery code">
          {code}
        </code>
        <CopyButton text={code} label="Copy recovery code" />
      </div>
      <div className="actions">
        <button type="button" className="btn secondary" onClick={download}>
          Download as .txt
        </button>
        <span role="status" className="copied">
          {downloaded}
        </span>
      </div>
      <div className="check">
        <input id={box} type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <label htmlFor={box}>I saved it</label>
      </div>
      <button type="button" className="btn" disabled={!saved} onClick={onDone}>
        {doneLabel}
      </button>
    </div>
  );
}
