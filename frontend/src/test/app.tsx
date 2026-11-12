/**
 * A whole app, rendered at an address, over the fake network: the school's
 * website (`renderApp`) or the admin dashboard (`renderAdmin`). Shared by the
 * tests that drive real pages: everything above `fetch` is the real app.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { adminRoutes } from '../../admin/router';
import { AuthProvider } from '../auth/AuthProvider';
import { setPortal, type Portal } from '../portal';
import { routes } from '../router';
import { json, problem } from './fakeApi';

export function me(baseRole: string, firstName = 'Kojo', extra: Record<string, unknown> = {}) {
  return {
    mfaRequired: false,
    mfaGraceUntil: null,
    id: `user-${baseRole}`,
    firstName,
    lastName: 'Asante',
    displayName: firstName,
    greeting: `Good morning, ${firstName}`,
    email: null,
    mobileE164: '+233200000003',
    status: 'ACTIVE',
    mfaEnabled: false,
    activeRole: { assignmentId: 'a1', key: baseRole, name: baseRole, baseRole, scopeType: 'INSTITUTION', scopeId: null },
    studentRef: null,
    permissions: [],
    ...extra,
  };
}

export const empty = () => json(200, { data: [] });
export const signedOut = () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in to continue.');
export const tokens = () => json(200, { accessToken: 'access-1', expiresIn: 600 });

/** The school's website: teachers, parents and pupils. */
export function renderApp(path = '/') {
  return renderAt('SCHOOL', routes, path);
}

/** The admin dashboard: superadmins and administrators. */
export function renderAdmin(path = '/') {
  return renderAt('ADMIN', adminRoutes, path);
}

function renderAt(portal: Portal, appRoutes: RouteObject[], path: string) {
  setPortal(portal);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}
