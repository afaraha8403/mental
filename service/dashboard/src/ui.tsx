import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { usePageHeading } from './hooks';
import { icons } from './icons';

/**
 * Page title row: the focusable `h1` (it also sets the document title), an optional description,
 * optional badges under the title, a breadcrumb or an eyebrow line above it and actions on the right.
 */
export function PageHeader({
  title,
  description,
  actions,
  meta,
  crumb,
  eyebrow,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  crumb?: ReactNode;
  eyebrow?: string;
}) {
  const heading = usePageHeading(title);
  return (
    <div className="page-header">
      <div>
        {crumb && <p className="crumb">{crumb}</p>}
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {description && <p className="lede">{description}</p>}
        {meta && <div className="meta">{meta}</div>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

/**
 * A titled block of a page. With `form` it renders a `<form>` named by its heading,
 * so the heading and the controls belong together.
 */
export function Section({
  title,
  description,
  id,
  tone,
  form,
  children,
}: {
  title: string;
  description?: ReactNode;
  id?: string;
  tone?: 'danger';
  form?: { onSubmit: (e: FormEvent) => void };
  children: ReactNode;
}) {
  const headingId = useId();
  const className = `section${tone ? ` ${tone}-zone` : ''}`;
  const head = (
    <div className="section-head">
      <h2 id={headingId}>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  );
  if (form)
    return (
      <form className={className} id={id} onSubmit={form.onSubmit} noValidate aria-labelledby={headingId}>
        {head}
        {children}
      </form>
    );
  return (
    <section className={className} id={id}>
      {head}
      {children}
    </section>
  );
}

/** What a list shows when it has nothing yet: a short title, one explaining sentence, an optional next step. */
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger';

/** A small status label. CSS writes it in sentence case, so pass the text as the data has it. */
export function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={tone === 'neutral' ? 'badge' : `badge ${tone}`}>{children}</span>;
}

const ICON = { success: '✓', error: '!', info: 'i' } as const;

/** A message in the page: `success` and `info` are polite status messages, `error` is an alert. */
export function Notice({ tone = 'info', children }: { tone?: keyof typeof ICON; children: ReactNode }) {
  return (
    <div className={`notice ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <span className="notice-mark" aria-hidden="true">
        {ICON[tone]}
      </span>
      <span>{children}</span>
    </div>
  );
}

/**
 * A success message that stays in the page as an empty live region until there is text,
 * so screen readers announce it when it appears.
 */
export function LiveNotice({ message }: { message: string }) {
  if (!message) return <p role="status" className="sr-only" />;
  return <Notice tone="success">{message}</Notice>;
}

/** A failed load with its message and a retry button. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="stack">
      <p className="error">{message}</p>
      <div className="actions">
        <button type="button" className="btn secondary" onClick={onRetry}>
          Try again
        </button>
      </div>
    </div>
  );
}

/**
 * A modal dialog on the native `<dialog>` element: it traps focus, closes on Escape or a click
 * on the backdrop, and hands focus back to the control that opened it.
 */
export function Dialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <DialogBody title={title} onClose={onClose}>
      {children}
    </DialogBody>
  );
}

function DialogBody({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const el = ref.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    el.querySelector<HTMLElement>('.dialog-body input, .dialog-body select, .dialog-body textarea')?.focus();
    return () => {
      if (el.open) el.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close.current();
  }

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      onCancel={(e) => {
        e.preventDefault();
        close.current();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close.current();
      }}
    >
      <div className="dialog-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="dialog-close" aria-label="Close" onClick={() => close.current()}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

/** A "Copy" button; `label` says what it copies, for screen readers. It copies `text` to the clipboard and announces "Copied" (or the failure) to screen readers. */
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
      <button type="button" className="btn" aria-label={label} onClick={() => void copy()}>
        {icons.copy}
        Copy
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

/**
 * A short row of numbered steps with the current one marked (`aria-current="step"`).
 * Steps before `current` read as done. `current` is 1-based.
 */
export function Steps({ label, steps, current }: { label: string; steps: ReactNode[]; current: number }) {
  return (
    <ol className="steps" aria-label={label}>
      {steps.map((step, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'current' : 'todo';
        return (
          <li key={n} className={state} aria-current={state === 'current' ? 'step' : undefined}>
            <span className="step-mark" aria-hidden="true">
              {state === 'done' ? '✓' : n}
            </span>
            <span>
              {step}
              {state === 'done' && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
