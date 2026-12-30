import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type Home, type RepositoryList } from './api';
import { STALE_MS, useKept, useLoad, type Load } from './hooks';
import { useRouter } from './router';

interface RepositoriesValue {
  load: Load<RepositoryList>;
  /** Reads the list again. The old one stays on the page until the new one is there. */
  reload: () => void;
  /** Asks GitHub now, and shows its answer everywhere. Rejects when that fails. */
  refresh: () => Promise<void>;
  /** What happened in everything the person syncs. The sidebar and the start page show the same answer. */
  home: Load<Home>;
  reloadHome: () => void;
}

const RepositoriesContext = createContext<RepositoriesValue | null>(null);

/** Whether GitHub just sent the person back from its install page, so the stored list is out of date. */
export const isBackFromGitHub = () => new URLSearchParams(window.location.search).has('setup_action');

/** Holds the list of repositories and what happened in them, for the navigation and every page of a signed-in person. */
export function RepositoriesProvider({ children }: { children: ReactNode }) {
  const [list, reloadList] = useLoad(() => (isBackFromGitHub() ? api.refreshRepositories() : api.repositories()), 'We could not load your repositories.');
  const [news, reloadHome] = useLoad(api.home, 'We could not load your start page.');
  const load = useKept(list);
  const home = useKept(news);
  const [fresh, setFresh] = useState<RepositoryList | null>(null);
  const readAt = useRef(Date.now());
  const { path } = useRouter();
  useEffect(() => {
    setFresh(null);
    readAt.current = Date.now();
  }, [list]);
  const catchUp = useCallback(() => {
    if (document.visibilityState === 'hidden' || Date.now() - readAt.current <= STALE_MS) return;
    readAt.current = Date.now();
    reloadList();
    reloadHome();
  }, [reloadList, reloadHome]);
  useEffect(catchUp, [path, catchUp]);
  useEffect(() => {
    document.addEventListener('visibilitychange', catchUp);
    return () => document.removeEventListener('visibilitychange', catchUp);
  }, [catchUp]);
  const refresh = useCallback(async () => setFresh(await api.refreshRepositories()), []);
  const value = useMemo(
    (): RepositoriesValue => ({ load: fresh ? { status: 'ready', data: fresh } : load, reload: reloadList, refresh, home, reloadHome }),
    [fresh, load, reloadList, refresh, home, reloadHome],
  );
  return <RepositoriesContext.Provider value={value}>{children}</RepositoriesContext.Provider>;
}

export function useRepositories(): RepositoriesValue {
  const ctx = useContext(RepositoriesContext);
  if (!ctx) throw new Error('useRepositories outside RepositoriesProvider');
  return ctx;
}
