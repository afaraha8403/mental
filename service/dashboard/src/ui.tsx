import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { usePageHeading } from './hooks';
import { icons } from './icons';

/**
 * The bar at the top of a page: the focusable `h1` (it also sets the document title) with a breadcrumb and a picture
 * before it, badges after it and actions at the end. A description stands under the bar.
 */
export function PageHeader({
  title,
  description,
  actions,
  meta,
  crumb,
  picture,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  meta?: ReactNode;
  crumb?: ReactNode;
  /** Stands before the title. */
  picture?: ReactNode;
}) {
  const heading = usePageHeading(title);
  return (
    <>
      <div className="bar">
        {crumb && <span className="crumb">{crumb}</span>}
        {picture}
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {meta && <div className="meta">{meta}</div>}
        {actions && <div className="bar-actions">{actions}</div>}
      </div>
      {description && <p className="lede">{description}</p>}
    </>
  );
}

/** The title of a page that is one card, for example a sign-in. It is the `h1` and sets the document title. */
export function CardHeader({ title, description, crumb }: { title: string; description?: ReactNode; crumb?: ReactNode }) {
  const heading = usePageHeading(title);
  return (
    <div className="card-header">
      {crumb && <p className="crumb">{crumb}</p>}
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {description && <p>{description}</p>}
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
  icon,
  action,
  form,
  children,
}: {
  title: string;
  description?: ReactNode;
  id?: string;
  icon?: ReactNode;
  /** Stands at the end of the title row. */
  action?: ReactNode;
  tone?: 'danger';
  form?: { onSubmit: (e: FormEvent) => void };
  children: ReactNode;
}) {
  const headingId = useId();
  const className = `section${tone ? ` ${tone}-zone` : ''}`;
  const head = (
    <div className="section-head">
      {icon && <span className="section-icon">{icon}</span>}
      <div>
        <h2 id={headingId}>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="section-action">{action}</div>}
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
export function EmptyState({ title, icon, children, action }: { title: string; icon?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <span className="empty-icon" aria-hidden="true">{icon}</span>}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger';

/** A small status label. CSS writes it in sentence case, so pass the text as the data has it. */
export function Badge({ tone = 'neutral', icon, children }: { tone?: Tone; icon?: ReactNode; children: ReactNode }) {
  return (
    <span className={tone === 'neutral' ? 'badge' : `badge ${tone}`}>
      {icon}
      <span>{children}</span>
    </span>
  );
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
  return (
    <div className={message ? 'notice success' : 'sr-only'} role="status">
      {message && (
        <>
          <span className="notice-mark" aria-hidden="true">
            {ICON.success}
          </span>
          <span>{message}</span>
        </>
      )}
    </div>
  );
}

/** Grey lines in the shape of a list, while it loads. `label` says what loads. */
export function Skeleton({ label, rows = 5 }: { label: string; rows?: number }) {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className="skeleton-row" aria-hidden="true">
          <span />
          <span />
        </span>
      ))}
    </div>
  );
}

/** A failed load with its message and a retry button. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="stack">
      <p className="error">{message}</p>
      <div className="actions">
        <button type="button" className="btn secondary" onClick={onRetry}>
          {icons.refresh}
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
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => close.current()}>
          {icons.close}
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

/** A "Copy" button; `label` says what it copies, for screen readers. It copies `text` to the clipboard and announces "Copied" (or the failure) to screen readers. `children` is the visible name instead of "Copy". */
export function CopyButton({ text, label, className = 'btn', icon = icons.copy, children }: { text: string; label: string; className?: string; icon?: ReactNode; children?: ReactNode }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('Copied');
    } catch {
      setMessage('Copy failed. Select the text and copy it yourself.');
    }
  }
  useEffect(() => {
    if (message !== 'Copied') return;
    const timer = setTimeout(() => setMessage(''), 4000);
    return () => clearTimeout(timer);
  }, [message]);
  return (
    <>
      <button type="button" className={className} aria-label={label} title={children ? undefined : label} onClick={() => void copy()}>
        {message === 'Copied' ? icons.check : icon}
        <span>{children ?? 'Copy'}</span>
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
