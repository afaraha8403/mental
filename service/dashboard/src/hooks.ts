import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { useSession } from './session';

export type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

/** Friendly text for a failed call; `rate_limited` and network errors get specific wording. */
export function describeError(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'Could not reach the server. Check your connection and try again.';
    if (e.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
  }
  return fallback;
}

/** Runs `fn` on mount and on `reload()`. A 401 expires the session instead of showing an error. */
export function useLoad<T>(fn: () => Promise<T>, fallback: string): [Load<T>, () => void] {
  const { expire } = useSession();
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    let live = true;
    latest.current().then(
      (data) => live && setState({ status: 'ready', data }),
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) expire();
        else setState({ status: 'error', message: describeError(e, fallback) });
      },
    );
    return () => {
      live = false;
    };
  }, [tick, expire, fallback]);
  return [state, () => setTick((n) => n + 1)];
}

/**
 * Busy flag and error text for one button or form. `run` reports whether the call
 * succeeded; a 401 expires the session instead of showing an error.
 */
export function useAction() {
  const { expire } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(
    async (action: () => Promise<unknown>, explain: string | ((e: unknown) => string)): Promise<boolean> => {
      setBusy(true);
      setError('');
      try {
        await action();
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) expire();
        else setError(typeof explain === 'string' ? describeError(e, explain) : explain(e));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [expire],
  );
  return { busy, error, setError, run };
}

/** Sets the document title and moves focus to the page heading on mount. */
export function usePageHeading(title: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · Mental Pro`;
    ref.current?.focus();
  }, [title]);
  return ref;
}

const RETURN_KEY = 'mental.returnTo';

const JOIN_PATH = /^\/join\/mtl_inv_[A-Za-z0-9]{1,64}$/;

/** Remembers where the user came from (`/device` or an invite link), so sign-in can send them back. localStorage, because the mail link may open in a new tab. */
export function setReturnTo(path: string | null) {
  try {
    if (path) localStorage.setItem(RETURN_KEY, path);
    else localStorage.removeItem(RETURN_KEY);
  } catch {
    // Storage blocked: sign-in lands on `/`.
  }
}

/** Reads and clears the remembered return path. Only `/device` and `/join/mtl_inv_…` are ever honoured. */
export function takeReturnTo(): string {
  try {
    const v = localStorage.getItem(RETURN_KEY);
    localStorage.removeItem(RETURN_KEY);
    return v !== null && (v === '/device' || JOIN_PATH.test(v)) ? v : '/';
  } catch {
    return '/';
  }
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatTime(ms: number): string {
  return dateFmt.format(new Date(ms));
}

const dayFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** A calendar date with no time of day. */
export function formatDate(ms: number): string {
  return dayFmt.format(new Date(ms));
}

/** Asks the browser to confirm before the tab closes or reloads. Used while a one-time secret is still on screen. */
export function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}
