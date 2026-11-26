import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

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
