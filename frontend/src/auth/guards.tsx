/**
 * Route guards. These shape what the app OFFERS; they are not the security.
 *
 * The API decides what each role may do and refuses everything else, so a
 * guard bypassed in the browser exposes nothing. What a guard does is keep a
 * parent from landing on an administrator's page and meeting a wall of
 * "permission denied".
 */

import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { Button, Loading } from '../components/ui';
import { type BaseRole, useAuth, useCan, useRole } from './AuthProvider';

export function RequireAuth({ children }: { children: ReactNode }) {
  const { state, retry } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') return <Loading label="Signing you in…" />;

  if (state.status === 'unreachable') {
    return (
      <div className="mx-auto mt-24 max-w-md rounded-lg bg-white p-6 text-center shadow-sm ring-1 ring-slate-200">
        <h1 className="text-lg font-semibold">Cannot reach the school server</h1>
        <p className="mt-2 text-sm text-slate-600">
          Check your connection. If it is working, the server may be restarting.
        </p>
        <Button className="mt-4" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }

  if (state.status === 'signed-out') {
    const next = location.pathname + location.search;
    return <Navigate to={`/sign-in${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} replace />;
  }

  return <>{children}</>;
}

export function RoleGate({ roles, children }: { roles: BaseRole[]; children: ReactNode }) {
  const role = useRole();
  if (!roles.includes(role)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** For pages a permission opens (any one of several), whichever role holds it. */
export function PermissionGate({ code, children }: { code: string | string[]; children: ReactNode }) {
  const can = useCan();
  if (!(Array.isArray(code) ? code : [code]).some(can)) return <Navigate to="/" replace />;
  return <>{children}</>;
}
