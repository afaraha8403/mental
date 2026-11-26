import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type Me } from './api';

export type SessionState =
  | { status: 'loading' }
  | { status: 'out' }
  | { status: 'error'; message: string }
  | { status: 'in'; me: Me };

interface SessionValue {
  state: SessionState;
  /** Re-reads `/v1/dash/me`. */
  refresh: () => Promise<void>;
  /** Marks the session as gone, for example after a 401 from any call. */
  expire: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

/** Holds the signed-in account, discovered by calling `GET /v1/dash/me`. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { account, entitlements } = await api.me();
      if (alive.current) setState({ status: 'in', me: { account, entitlements } });
    } catch (e) {
      if (!alive.current) return;
      if (e instanceof ApiError && e.status === 401) setState({ status: 'out' });
      else setState({ status: 'error', message: 'We could not load your account. Check your connection and try again.' });
    }
  }, []);
  const expire = useCallback(() => setState({ status: 'out' }), []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ state, refresh, expire }), [state, refresh, expire]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}
