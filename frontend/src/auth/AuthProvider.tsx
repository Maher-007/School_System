/**
 * Who is signed in, for the whole app.
 *
 * On load the session is RESTORED from the refresh cookie, so a reload or a
 * new tab does not ask for the password again. Nothing about the session is
 * kept in storage; see api/session.ts for why.
 */

import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, call, type Schemas } from '../api/client';
import { ApiError } from '../api/errors';
import { endSession, onSessionChange, refreshSession, startSession } from '../api/session';

export type Me = Schemas['MeResponse'];
export type BaseRole = 'SUPERADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT';

type AuthState =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; me: Me };

interface AuthContextValue {
  state: AuthState;
  signIn: (identifier: string, password: string) => Promise<void>;
  /** `everywhere` also ends every other session, on every device. */
  signOut: (options?: { everywhere?: boolean }) => Promise<void>;
  retry: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const queryClient = useQueryClient();

  const loadMe = useCallback(async () => {
    const me = await call(() => api.GET('/api/v1/me'));
    setState({ status: 'signed-in', me });
  }, []);

  const restore = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      if (await refreshSession()) await loadMe();
      else setState({ status: 'signed-out' });
    } catch (error) {
      setState({ status: error instanceof ApiError && error.status === 0 ? 'unreachable' : 'signed-out' });
    }
  }, [loadMe]);

  useEffect(() => {
    void restore();
  }, [restore]);

  // Signed out elsewhere (another tab, or the server revoked the session):
  // drop everything cached, so the next person at this desk sees nothing.
  useEffect(
    () =>
      onSessionChange((signedIn) => {
        if (!signedIn) {
          queryClient.clear();
          setState({ status: 'signed-out' });
        }
      }),
    [queryClient],
  );

  const signIn = useCallback(
    async (identifier: string, password: string) => {
      const tokens = await call(() =>
        api.POST('/api/v1/auth/login', { body: { identifier, password } }),
      );
      startSession(tokens.accessToken, tokens.expiresIn);
      queryClient.clear();
      await loadMe();
    },
    [loadMe, queryClient],
  );

  const signOut = useCallback(async ({ everywhere = false }: { everywhere?: boolean } = {}) => {
    try {
      await call(() => api.POST(everywhere ? '/api/v1/auth/logout-all' : '/api/v1/auth/logout'));
    } catch {
      // Signing out must always work on this device, even if the server
      // cannot be told: the token is dropped regardless.
    } finally {
      endSession();
      queryClient.clear();
      setState({ status: 'signed-out' });
    }
  }, [queryClient]);

  const value = useMemo(
    () => ({ state, signIn, signOut, retry: () => void restore() }),
    [state, signIn, signOut, restore],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}

/** The signed-in person. Only for pages behind <RequireAuth>. */
export function useMe(): Me {
  const { state } = useAuth();
  if (state.status !== 'signed-in') throw new Error('useMe used while signed out');
  return state.me;
}

export function useRole(): BaseRole {
  return useMe().activeRole.baseRole as BaseRole;
}

export const ADMIN_ROLES: BaseRole[] = ['SUPERADMIN', 'ADMIN'];
