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
import { portal } from '../portal';

export type Me = Schemas['MeResponse'];
export type BaseRole = 'SUPERADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT';
/** The password was right; a code from the authenticator app comes next. */
export type MfaChallenge = Schemas['MfaChallengeResponse'];
export type MfaMethod = 'TOTP' | 'RECOVERY_CODE';

type AuthState =
  | { status: 'loading' }
  | { status: 'unreachable' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; me: Me };

interface AuthContextValue {
  state: AuthState;
  /** Resolves to a challenge when a code is needed next, or null when signed in. */
  signIn: (identifier: string, password: string) => Promise<MfaChallenge | null>;
  completeMfa: (challenge: MfaChallenge, method: MfaMethod, code: string, trustDevice: boolean) => Promise<void>;
  /** Re-reads who is signed in, after something about them changed. */
  reloadMe: () => Promise<void>;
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

  const begin = useCallback(
    async (tokens: Schemas['TokenResponse']) => {
      startSession(tokens.accessToken, tokens.expiresIn);
      queryClient.clear();
      await loadMe();
    },
    [loadMe, queryClient],
  );

  const signIn = useCallback(
    async (identifier: string, password: string) => {
      const result = await call(() => api.POST('/api/v1/auth/login', { body: { identifier, password, portal: portal() } }));
      if ('mfaRequired' in result) return result;
      await begin(result);
      return null;
    },
    [begin],
  );

  const completeMfa = useCallback(
    async (challenge: MfaChallenge, method: MfaMethod, code: string, trustDevice: boolean) => {
      const tokens = await call(() =>
        api.POST('/api/v1/auth/login/mfa', {
          body: { challengeToken: challenge.challengeToken, method, code, trustDevice, portal: portal() },
        }),
      );
      await begin(tokens);
    },
    [begin],
  );

  const signOut = useCallback(async ({ everywhere = false }: { everywhere?: boolean } = {}) => {
    try {
      const params = { params: { query: { portal: portal() } } };
      await call(() =>
        everywhere ? api.POST('/api/v1/auth/logout-all', params) : api.POST('/api/v1/auth/logout', params),
      );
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
    () => ({ state, signIn, completeMfa, reloadMe: loadMe, signOut, retry: () => void restore() }),
    [state, signIn, completeMfa, loadMe, signOut, restore],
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

/**
 * Whether the active role holds a permission, by its code ("fees.read").
 * For deciding what to OFFER: the API checks again, with the conditions.
 */
export function useCan(): (code: string) => boolean {
  const permissions = useMe().permissions;
  return useCallback((code: string) => permissions.includes(code), [permissions]);
}
