/**
 * The school's website and the admin dashboard, two apps over one API: each
 * says which it is when signing in, sends an account that belongs on the
 * other one there, and has none of the other's pages.
 */

import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { empty, me, renderAdmin, renderApp, signedOut, tokens } from './test/app';
import { fakeApi, json, problem } from './test/fakeApi';

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Phone number, email or username'), '0200000002');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('two apps', () => {
  it('sends an administrator from the school’s website to the admin dashboard', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': () =>
        problem(403, 'WRONG_PORTAL', 'Administrators sign in on the admin dashboard, not the school’s website.', { portal: 'ADMIN' }),
    });
    renderApp('/sign-in');
    const user = userEvent.setup();
    await signIn(user);

    expect(await screen.findByText(/Administrators sign in on the admin dashboard/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the admin dashboard' })).toHaveAttribute('href', 'http://localhost:5191');
    expect(sent.find((s) => s.path === '/api/v1/auth/login')?.body).toMatchObject({ portal: 'SCHOOL' });
    // The website does not advertise the dashboard to everyone else.
    expect(screen.queryByText(/sign in on the school’s website/)).not.toBeInTheDocument();
  });

  it('signs an administrator in on the dashboard, which says what it is', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/academic-years/current': () => problem(404, 'NOT_FOUND', 'No academic year has been set as current yet.'),
    });
    renderAdmin('/sign-in');
    expect(await screen.findByText('Admin dashboard')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'the school’s website' })).toHaveAttribute('href', 'http://localhost:5190');
    const user = userEvent.setup();
    await signIn(user);

    expect(await screen.findByRole('heading', { name: 'Good morning, Abena' })).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/auth/login')?.body).toMatchObject({ portal: 'ADMIN' });
  });

  it('turns a teacher away from the dashboard, pointing to the website', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': () =>
        problem(403, 'WRONG_PORTAL', 'This is the admin dashboard. Teachers, parents and pupils sign in on the school’s website.', {
          portal: 'SCHOOL',
        }),
    });
    renderAdmin('/sign-in');
    const user = userEvent.setup();
    await signIn(user);

    expect(await screen.findByText(/This is the admin dashboard/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the school’s website' })).toHaveAttribute('href', 'http://localhost:5190');
  });

  it('offers a session that belongs on the other app the way there, or signing out', async () => {
    // A cookie from before the two were separated: renewed, but an administrator's.
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'POST /api/v1/auth/logout': () => new Response(null, { status: 204 }),
    });
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'This account signs in on the admin dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Sign out here' }));
    await waitFor(() => expect(sent.some((s) => s.path === '/api/v1/auth/logout')).toBe(true));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('has none of the dashboard’s pages on the website', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER')),
      'GET /api/v1/me/teaching': empty,
      'GET /api/v1/class-sessions': empty,
    });
    renderApp('/students');
    expect(await screen.findByText('There is nothing at this address')).toBeInTheDocument();
  });
});
