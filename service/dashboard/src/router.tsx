import { createContext, useCallback, useContext, useEffect, useMemo, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';

interface Loc {
  path: string;
  search: string;
}

interface RouterValue extends Loc {
  navigate: (to: string, opts?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

function read(): Loc {
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  return { path, search: window.location.search };
}

/** Minimal History API router: one location, `navigate`, and popstate. */
export function Router({ children }: { children: ReactNode }) {
  const [loc, setLoc] = useState<Loc>(read);
  useEffect(() => {
    const onPop = () => setLoc(read());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to: string, opts?: { replace?: boolean }) => {
    if (opts?.replace) window.history.replaceState(window.history.state, '', to);
    else window.history.pushState({ entry: crypto.randomUUID() }, '', to);
    setLoc(read());
  }, []);
  const value = useMemo(() => ({ ...loc, navigate }), [loc, navigate]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

/** Which entry of the history is open. It stays the same when the address of the entry is replaced. */
export const historyEntry = (): string => (window.history.state as { entry?: string } | null)?.entry ?? 'first';

export function useRouter(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter outside Router');
  return ctx;
}

/** Same-origin link that navigates without a reload. */
export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const { navigate } = useRouter();
  return (
    <a
      {...rest}
      href={to}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }}
    />
  );
}

/** Replaces the current location with `to` as soon as it renders, so the old URL is not left in the history. */
export function Redirect({ to }: { to: string }) {
  const { navigate } = useRouter();
  useEffect(() => navigate(to, { replace: true }), [navigate, to]);
  return null;
}

/** The query of the current address, and a way to change some of it. An empty value takes its name out. */
export function useQuery(): [URLSearchParams, (patch: Record<string, string | null | undefined>, opts?: { replace?: boolean }) => void, (patch: Record<string, string | null | undefined>) => string] {
  const { path, search, navigate } = useRouter();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const href = useCallback(
    (patch: Record<string, string | null | undefined>) => {
      const next = new URLSearchParams(search);
      for (const [name, value] of Object.entries(patch)) value ? next.set(name, value) : next.delete(name);
      return `${path}${next.size > 0 ? `?${next}` : ''}`;
    },
    [path, search],
  );
  const set = useCallback((patch: Record<string, string | null | undefined>, opts?: { replace?: boolean }) => navigate(href(patch), opts), [href, navigate]);
  return [params, set, href];
}
