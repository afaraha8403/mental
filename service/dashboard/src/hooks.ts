import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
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
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return [state, reload];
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

/** The last answer that worked, so a read in the background that fails takes nothing off the page. */
export function useKept<T>(load: Load<T>): Load<T> {
  const kept = useRef(load);
  if (load.status === 'ready' || kept.current.status !== 'ready') kept.current = load;
  return kept.current;
}

/** What is older than this is read again when the person comes back to it. */
export const STALE_MS = 30_000;

/** Runs `read` when the person comes back to the tab after a while. */
export function useReturn(read: () => void) {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    let last = Date.now();
    const onChange = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last <= STALE_MS) return;
      last = Date.now();
      latest.current();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
}

/** Sets the document title and moves focus to the page heading on mount. */
export function usePageHeading(title: string) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · Mental Pro`;
    ref.current?.focus({ preventScroll: true });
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

const longDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const longDayYearFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const clockFmt = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

/** The time of day. */
export const formatClock = (ms: number): string => clockFmt.format(new Date(ms));

const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** A day as the heading of a list: "Today", "Yesterday", or its name and date. */
export function formatDay(ms: number, now = Date.now()): string {
  const day = new Date(ms);
  const ago = Math.round((dayOf(new Date(now)) - dayOf(day)) / 86_400_000);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return (day.getFullYear() === new Date(now).getFullYear() ? longDayFmt : longDayYearFmt).format(day);
}

/** How long ago, in short: "just now", "12 min ago", "3 h ago", "2 days ago", then the date. */
export function formatAgo(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  const days = Math.floor(min / (24 * 60));
  if (days < 7) return days === 1 ? '1 day ago' : `${days} days ago`;
  return formatDate(ms);
}

/** Whether the media query matches now, also after a change of the window. */
export function useMedia(media: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia?.(media).matches ?? false);
  useEffect(() => {
    const list = window.matchMedia?.(media);
    if (!list) return;
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [media]);
  return matches;
}

/** Moves the focus to a search box when the person types `/` outside a field. */
export function useSlash(box: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target instanceof HTMLElement ? e.target : null;
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || at?.closest('input, textarea, select, dialog, [contenteditable]')) return;
      e.preventDefault();
      box.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [box]);
}
