import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, type RepositoryList } from './api';
import { useLoad, type Load } from './hooks';
import { useRouter } from './router';

interface RepositoriesValue {
  load: Load<RepositoryList>;
  /** Reads the list again. The old one stays on the page until the new one is there. */
  reload: () => void;
  /** Asks GitHub now, and shows its answer everywhere. Rejects when that fails. */
  refresh: () => Promise<void>;
}

/** A list older than this is read again when the person opens another page. */
const STALE_MS = 30_000;

const RepositoriesContext = createContext<RepositoriesValue | null>(null);

/** Whether GitHub just sent the person back from its install page, so the stored list is out of date. */
export const isBackFromGitHub = () => new URLSearchParams(window.location.search).has('setup_action');

/** Holds the list of repositories for the navigation and every page of a signed-in person. */
export function RepositoriesProvider({ children }: { children: ReactNode }) {
  const [load, reloadList] = useLoad(() => (isBackFromGitHub() ? api.refreshRepositories() : api.repositories()), 'We could not load your repositories.');
  const [fresh, setFresh] = useState<RepositoryList | null>(null);
  const readAt = useRef(Date.now());
  const { path } = useRouter();
  useEffect(() => {
    setFresh(null);
    readAt.current = Date.now();
  }, [load]);
  useEffect(() => {
    if (Date.now() - readAt.current > STALE_MS) reloadList();
  }, [path, reloadList]);
  const refresh = useCallback(async () => setFresh(await api.refreshRepositories()), []);
  const value = useMemo((): RepositoriesValue => ({ load: fresh ? { status: 'ready', data: fresh } : load, reload: reloadList, refresh }), [fresh, load, reloadList, refresh]);
  return <RepositoriesContext.Provider value={value}>{children}</RepositoriesContext.Provider>;
}

export function useRepositories(): RepositoriesValue {
  const ctx = useContext(RepositoriesContext);
  if (!ctx) throw new Error('useRepositories outside RepositoriesProvider');
  return ctx;
}
