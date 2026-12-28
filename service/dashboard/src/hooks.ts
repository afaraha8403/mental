import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { useSession } from './session';

export type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

/** Friendly text for a failed call; `rate_limited` and network errors get specific wording. */
export function describeError(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return 'Could not reach the server. Check your connection and try again.';
    if (e.status === 429) return 'Too many attempts. Wait a few minutes and try again.';
    if (e.requestId) return `${fallback} Reference: ${e.requestId}`;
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

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function formatTime(ms: number): string {
  return dateFmt.format(new Date(ms));
}

const dayFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** A calendar date with no time of day. */
export function formatDate(ms: number): string {
  return dayFmt.format(new Date(ms));
}
