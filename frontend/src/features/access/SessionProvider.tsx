import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import apiRequest, { ApiError, apiJson } from '../../api/client';
import type { Session } from '../../api/client';

type SessionState =
  | { status: 'loading' | 'signed-out' | 'unavailable' }
  | { status: 'signed-in'; session: Session };

interface SessionContextValue {
  state: SessionState;
  retry: () => void;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  request: typeof apiRequest;
}

const SessionContext = createContext<SessionContextValue | null>(null);
const csrfKey = 'smart-inventory:csrf';
const renewInterval = 4 * 60 * 1000;

function rememberCsrf(token?: string) {
  try {
    if (token) {
      window.sessionStorage.setItem(csrfKey, token);
    } else {
      window.sessionStorage.removeItem(csrfKey);
    }
  } catch {
    return;
  }
}

function storedCsrf() {
  try {
    return window.sessionStorage.getItem(csrfKey);
  } catch {
    return null;
  }
}

function isDenied(error: unknown) {
  return error instanceof ApiError && [401, 403].includes(error.status);
}

export function useSession() {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error('SessionProvider is required.');
  }
  return context;
}

export default function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const current = useRef<Session | undefined>(undefined);
  const renewal = useRef<Promise<Session | undefined> | null>(null);
  const signingOut = useRef(false);

  const adopt = useCallback((session?: Session) => {
    current.current = session;
    rememberCsrf(session?.csrf_token);
    setState(session ? { status: 'signed-in', session } : { status: 'signed-out' });
  }, []);

  const renew = useCallback((csrfToken: string) => {
    if (signingOut.current) {
      return Promise.resolve(undefined);
    }
    renewal.current ??= apiRequest<Session>('/api/v1/auth/renew', { method: 'POST', csrfToken })
      .finally(() => { renewal.current = null; });
    return renewal.current;
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function restore() {
      try {
        let session: Session | undefined;
        try {
          session = await apiRequest<Session>('/api/v1/auth/session', { signal });
        } catch (error) {
          if (signal.aborted || !isDenied(error)) {
            throw error;
          }
          const csrfToken = storedCsrf();
          if (csrfToken) {
            session = await renew(csrfToken);
          }
        }
        if (!signal.aborted) {
          adopt(session);
        }
      } catch (error) {
        if (!signal.aborted) {
          if (isDenied(error)) {
            adopt();
          } else {
            setState({ status: 'unavailable' });
          }
        }
      }
    }
    void restore();
    return () => controller.abort();
  }, [adopt, attempt, renew]);

  const refresh = useCallback(async (session: Session) => {
    if (signingOut.current || !current.current) {
      return undefined;
    }
    if (current.current !== session) {
      return current.current;
    }
    try {
      const updated = await renew(session.csrf_token);
      if (!signingOut.current && current.current === session) {
        adopt(updated);
      }
      return signingOut.current ? undefined : current.current;
    } catch (error) {
      if (isDenied(error) && current.current === session && !signingOut.current) {
        adopt();
      }
      throw error;
    }
  }, [adopt, renew]);

  const activeSession = state.status === 'signed-in' ? state.session : undefined;
  useEffect(() => {
    if (!activeSession) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void refresh(activeSession).catch(() => undefined);
    }, renewInterval);
    return () => window.clearInterval(timer);
  }, [activeSession, refresh]);

  const request: typeof apiRequest = useCallback(async <Result,>(
    path: string,
    options?: Parameters<typeof apiRequest>[1],
  ) => {
    const session = current.current;
    try {
      return await apiRequest<Result>(path, { ...options, csrfToken: session?.csrf_token });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401 || !session
        || options?.signal?.aborted || signingOut.current) {
        throw error;
      }
      const updated = await refresh(session);
      if (!updated || options?.signal?.aborted) {
        throw error;
      }
      return apiRequest<Result>(path, { ...options, csrfToken: updated.csrf_token });
    }
  }, [refresh]);

  async function signIn(username: string, password: string) {
    const session = await apiRequest<Session>('/api/v1/auth/login', apiJson('POST', {
      username, password,
    }));
    if (!session) {
      throw new Error('No session returned.');
    }
    adopt(session);
  }

  async function signOut() {
    signingOut.current = true;
    try {
      await renewal.current?.catch(() => undefined);
      await apiRequest('/api/v1/auth/logout', {
        method: 'POST', csrfToken: current.current?.csrf_token,
      });
      adopt();
    } finally {
      signingOut.current = false;
    }
  }

  function retry() {
    setState({ status: 'loading' });
    setAttempt((count) => count + 1);
  }

  return (
    <SessionContext value={{ state, retry, signIn, signOut, request }}>
      {children}
    </SessionContext>
  );
}
