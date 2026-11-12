/**
 * What both apps' routes share: the sign-in page, the signed-in shell, the
 * pages everyone has (home, security, calendar), and the guards.
 */

import type { ReactNode } from 'react';
import { Link, type RouteObject } from 'react-router';
import { ADMIN_ROLES, type BaseRole } from './auth/AuthProvider';
import { PermissionGate, RequireAuth, RoleGate } from './auth/guards';
import { EmptyState } from './components/ui';
import { AppShell } from './layout/AppShell';
import { CalendarPage } from './pages/calendar/CalendarPage';
import { HomePage } from './pages/HomePage';
import { SecurityPage } from './pages/SecurityPage';
import { SignInPage } from './pages/SignInPage';

export function only(roles: BaseRole[], page: ReactNode) {
  return <RoleGate roles={roles}>{page}</RoleGate>;
}

/** A staff page that one permission opens. */
export function staff(code: string | string[], page: ReactNode) {
  return only(ADMIN_ROLES, <PermissionGate code={code}>{page}</PermissionGate>);
}

function NotFoundPage() {
  return (
    <EmptyState title="There is nothing at this address">
      <Link to="/" className="font-semibold text-brand-700 underline">
        Go to the home page
      </Link>
    </EmptyState>
  );
}

/** An app: signing in, then its own pages inside the shell. */
export function app(pages: RouteObject[]): RouteObject[] {
  return [
    { path: '/sign-in', element: <SignInPage /> },
    {
      path: '/',
      element: (
        <RequireAuth>
          <AppShell />
        </RequireAuth>
      ),
      children: [
        { index: true, element: <HomePage /> },
        { path: 'security', element: <SecurityPage /> },
        { path: 'calendar', element: <PermissionGate code="calendar.read"><CalendarPage /></PermissionGate> },
        ...pages,
        { path: '*', element: <NotFoundPage /> },
      ],
    },
  ];
}
