/**
 * The whole app, rendered at an address, over the fake network. Shared by the
 * tests that drive real pages: everything above `fetch` is the real app.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AuthProvider } from '../auth/AuthProvider';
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

export function renderApp(path = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return router;
}
