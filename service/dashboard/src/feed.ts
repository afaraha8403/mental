import { useEffect, useRef, useState } from 'react';
import { api, ApiError, query, type FeedPage, type NoteFilter } from './api';
import { describeError, useAction, useReturn, type Load } from './hooks';
import { noteRef } from './notes';
import { useSession } from './session';

/** A list whose first page was read again. What a newer note pushed off that page stays, and so do the pages after it. */
export function refreshed(old: FeedPage, page: FeedPage): FeedPage {
  if (old.notes.length <= page.notes.length || page.next === null) return page;
  const had = new Set(old.notes.map(noteRef));
  const has = new Set(page.notes.map(noteRef));
  const arrived = page.notes.filter((n) => !had.has(noteRef(n))).length;
  return { ...page, next: old.next, notes: [...page.notes, ...old.notes.slice(page.notes.length - arrived).filter((n) => !has.has(noteRef(n)))] };
}

/** The notes that `filter` asks for, page by page. The old list stays on the page while a new one loads. */
export function useFeed(filter: NoteFilter) {
  const { expire } = useSession();
  const [state, setState] = useState<Load<FeedPage>>({ status: 'loading' });
  const [busy, setBusy] = useState(true);
  const [tick, setTick] = useState(0);
  const more = useAction();
  const key = query({ ...filter });
  const current = useRef(filter);
  current.current = filter;

  useEffect(() => {
    let live = true;
    setBusy(true);
    api
      .feed(current.current)
      .then(
        (data) => live && setState({ status: 'ready', data }),
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ApiError && e.status === 401) expire();
          else setState({ status: 'error', message: describeError(e, 'We could not load your notes.') });
        },
      )
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [key, tick, expire]);

  // What an agent wrote meanwhile shows up when the person comes back. A failure leaves the list as it is.
  useReturn(() => {
    const asked = key;
    api.feed(current.current).then(
      (page) => query({ ...current.current }) === asked && setState((s) => ({ status: 'ready', data: s.status === 'ready' ? refreshed(s.data, page) : page })),
      () => {},
    );
  });

  const next = state.status === 'ready' ? state.data.next : null;
  const showMore = () =>
    more.run(async () => {
      const page = await api.feed(current.current, next!);
      // Another filter was chosen meanwhile: this page belongs to the list before.
      if (query({ ...current.current }) !== key) return;
      setState((s) => (s.status === 'ready' ? { status: 'ready', data: { ...page, notes: [...s.data.notes, ...page.notes] } } : s));
    }, 'We could not load more notes. Try again.');
  return { state, busy, reload: () => setTick((n) => n + 1), more: { next, showMore, busy: more.busy, error: more.error } };
}
