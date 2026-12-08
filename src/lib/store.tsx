import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { adapter } from './db';
import type { DataAdapter } from './db/types';
import { currentWeek } from './domain';
import type { Player, Session, Snapshot, Week } from './types';

export type AppStatus = 'loading' | 'signed-out' | 'onboarding' | 'ready' | 'error';

export interface Toast {
  id: number;
  message: string;
  tone: 'ok' | 'error';
}

interface AppContextValue {
  status: AppStatus;
  error: string | null;
  session: Session | null;
  snapshot: Snapshot | null;
  me: Player | null;
  week: Week | null;
  api: DataAdapter;
  mode: DataAdapter['mode'];
  modeLabel: string;
  toast: Toast | null;
  refresh: () => Promise<void>;
  mutate: (
    action: (api: DataAdapter, session: Session) => Promise<unknown>,
    successMessage?: string,
  ) => Promise<boolean>;
  notify: (message: string, tone?: 'ok' | 'error') => void;
  signOut: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AppStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const busy = useRef(false);

  const notify = useCallback((message: string, tone: 'ok' | 'error' = 'ok') => {
    setToast({ id: Date.now(), message, tone });
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const active = await adapter.getSession();
      setSession(active);
      if (!active) {
        setSnapshot(null);
        setStatus('signed-out');
        setError(null);
        return;
      }
      const snap = await adapter.loadSnapshot(active);
      if (!snap) {
        setSnapshot(null);
        setStatus('onboarding');
        setError(null);
        return;
      }
      setSnapshot(snap);
      setStatus('ready');
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load your data.');
      setStatus('error');
    } finally {
      busy.current = false;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribeAuth = adapter.onAuthChange(() => {
      void refresh();
    });
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribeAuth();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const sessionUserId = session?.userId ?? null;

  useEffect(() => {
    if (!session || status === 'signed-out') return;
    const unsubscribe = adapter.subscribe(session, () => {
      void refresh();
    });
    return unsubscribe;
  }, [sessionUserId, status, refresh, session]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const mutate = useCallback<AppContextValue['mutate']>(
    async (action, successMessage) => {
      if (!session) {
        notify('Sign in again to continue.', 'error');
        return false;
      }
      try {
        await action(adapter, session);
        await refresh();
        if (successMessage) notify(successMessage);
        return true;
      } catch (cause) {
        notify(cause instanceof Error ? cause.message : 'Something went wrong.', 'error');
        return false;
      }
    },
    [session, refresh, notify],
  );

  const signOut = useCallback(async () => {
    await adapter.signOut();
    setSnapshot(null);
    setSession(null);
    setStatus('signed-out');
  }, []);

  const week = useMemo(() => (snapshot ? currentWeek(snapshot.weeks) : null), [snapshot]);

  const value = useMemo<AppContextValue>(
    () => ({
      status,
      error,
      session,
      snapshot,
      me: snapshot?.me ?? null,
      week,
      api: adapter,
      mode: adapter.mode,
      modeLabel: adapter.label,
      toast,
      refresh,
      mutate,
      notify,
      signOut,
    }),
    [status, error, session, snapshot, week, toast, refresh, mutate, notify, signOut],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used inside AppProvider');
  return context;
}
