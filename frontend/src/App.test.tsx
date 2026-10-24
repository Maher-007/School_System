/**
 * The app as a whole: signing in, staying signed in, and seeing only what the
 * role is for. The network is faked; everything above it is the real app.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from './auth/AuthProvider';
import { routes } from './router';
import { fakeApi, json, problem } from './test/fakeApi';

function me(baseRole: string, firstName = 'Kojo') {
  return {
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
    studentId: null,
  };
}

const empty = () => json(200, { data: [] });
const signedOut = () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in to continue.');
const tokens = () => json(200, { accessToken: 'access-1', expiresIn: 600 });

function renderApp(path = '/') {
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

describe('signing in', () => {
  it('sends a signed-out visitor to the sign-in page', async () => {
    fakeApi({ 'POST /api/v1/auth/refresh': signedOut });

    const router = renderApp('/marks');

    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    // And remembers where they were going.
    expect(router.state.location.search).toBe('?next=%2Fmarks');
  });

  it('shows the API’s own sentence when the password is wrong, and clears the password', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': () =>
        problem(401, 'BAD_CREDENTIALS', 'That phone number or password is not correct.', { requestId: 'r-42' }),
    });
    renderApp('/sign-in');
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number, email or username'), '024 123 4567');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('That phone number or password is not correct.')).toBeInTheDocument();
    expect(screen.getByText('r-42')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('signs a teacher in and shows a teacher’s home', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER')),
      'GET /api/v1/me/teaching': empty,
      'GET /api/v1/class-sessions': empty,
    });
    renderApp('/sign-in');
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number, email or username'), '0200000003');
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Good morning, Kojo' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(nav).toHaveTextContent('Registers');
    expect(nav).toHaveTextContent('Marks');
    expect(nav).not.toHaveTextContent('Pupils');
    // The phone number goes to the server as typed; the server normalises it.
    expect(sent.find((s) => s.path === '/api/v1/auth/login')?.body).toEqual({
      identifier: '0200000003',
      password: 'secret',
    });
    expect(await screen.findByText('You are up to date')).toBeInTheDocument();
  });
});

describe('staying signed in', () => {
  it('restores the session from the cookie without asking for the password', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('PARENT', 'Efua')),
      'GET /api/v1/me/children': empty,
    });

    renderApp('/');

    expect(await screen.findByRole('heading', { name: 'Good morning, Efua' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(await screen.findByText('No children are linked to your account yet')).toBeInTheDocument();
  });

  it('says so when the server cannot be reached, rather than pretending you are signed out', async () => {
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));

    renderApp('/');

    expect(await screen.findByText('Cannot reach the school server')).toBeInTheDocument();
  });

  it('signs out, and forgets the session', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': [tokens, signedOut],
      'GET /api/v1/me': () => json(200, me('STUDENT', 'Ama')),
      'GET /api/v1/me/report-cards': empty,
      'POST /api/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    renderApp('/');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    const logout = sent.find((s) => s.path === '/api/v1/auth/logout');
    expect(logout?.authorization).toBe('Bearer access-1');
  });
});

describe('what each role is offered', () => {
  it('keeps a parent off an administrator’s page', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('PARENT', 'Efua')),
      'GET /api/v1/me/children': empty,
    });

    const router = renderApp('/students');

    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(await screen.findByRole('heading', { name: 'Good morning, Efua' })).toBeInTheDocument();
  });

  it('offers an administrator the school’s records', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/academic-years/current': () =>
        problem(404, 'NOT_FOUND', 'No academic year has been set as current yet.'),
    });

    renderApp('/');

    const nav = await screen.findByRole('navigation', { name: 'Main' });
    for (const item of ['Pupils', 'Classes', 'Years and terms', 'Report cards', 'Accounts']) {
      expect(nav).toHaveTextContent(item);
    }
    expect(nav).not.toHaveTextContent('Grading scales'); // superadmin only
    expect(await screen.findByText(/No year is set as current yet/)).toBeInTheDocument();
  });
});
