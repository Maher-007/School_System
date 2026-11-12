/**
 * Two-factor sign-in in the app: the code step, setting it up, and what a
 * role that needs it sees before and after its time is up.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { empty, me, renderAdmin, renderApp, signedOut, tokens } from '../test/app';
import { fakeApi, json, problem } from '../test/fakeApi';

const challenge = () =>
  json(200, { mfaRequired: true, challengeToken: 'challenge-1', methods: ['TOTP', 'RECOVERY_CODE'], expiresIn: 300 });

async function typePassword(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Phone number, email or username'), '0200000002');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('signing in with two-factor', () => {
  it('asks for the code after the password, and sends it with the challenge', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': challenge,
      'POST /api/v1/auth/login/mfa': tokens,
      'GET /api/v1/me': () => json(200, me('TEACHER', 'Kojo', { mfaEnabled: true })),
      'GET /api/v1/me/teaching': empty,
      'GET /api/v1/class-sessions': empty,
    });
    renderApp('/sign-in');
    const user = userEvent.setup();
    await typePassword(user);

    expect(await screen.findByText(/Open your authenticator app/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Code'), '123456');
    await user.click(screen.getByLabelText(/Don’t ask on this browser/));
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByRole('heading', { name: 'Good morning, Kojo' })).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/auth/login/mfa')?.body).toEqual({
      challengeToken: 'challenge-1',
      method: 'TOTP',
      code: '123456',
      trustDevice: true,
      portal: 'SCHOOL',
    });
  });

  it('takes a recovery code instead, and keeps the step after a wrong code', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': challenge,
      'POST /api/v1/auth/login/mfa': () =>
        problem(401, 'BAD_CREDENTIALS', 'That recovery code is not right, or has already been used.'),
    });
    renderApp('/sign-in');
    const user = userEvent.setup();
    await typePassword(user);

    await user.click(await screen.findByRole('button', { name: 'Use a recovery code' }));
    await user.type(screen.getByLabelText('Recovery code'), 'ABCD-EFGH');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText(/has already been used/)).toBeInTheDocument();
    expect(screen.getByLabelText('Recovery code')).toHaveValue('');
    expect(sent.find((s) => s.path === '/api/v1/auth/login/mfa')?.body).toMatchObject({ method: 'RECOVERY_CODE' });
  });

  it('goes back to the password when the challenge has run out', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': signedOut,
      'POST /api/v1/auth/login': challenge,
      'POST /api/v1/auth/login/mfa': () =>
        problem(401, 'NOT_AUTHENTICATED', 'That sign-in took too long. Please enter your password again.'),
    });
    renderApp('/sign-in');
    const user = userEvent.setup();
    await typePassword(user);
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    expect(await screen.findByText(/took too long/)).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });
});

describe('setting it up', () => {
  it('confirms the password, shows the QR code, and hands over recovery codes once', async () => {
    const codes = Array.from({ length: 10 }, (_, i) => `CODE-000${i}`);
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': [
        () => json(200, me('TEACHER')),
        () => json(200, me('TEACHER', 'Kojo', { mfaEnabled: true })),
      ],
      'GET /api/v1/me/security': [
        () => json(200, { mfaEnabled: false, mfaRequired: false, mfaGraceUntil: null, factors: [], recoveryCodesLeft: 0 }),
        () =>
          json(200, {
            mfaEnabled: true,
            mfaRequired: false,
            mfaGraceUntil: null,
            factors: [{ id: 'f1', type: 'TOTP', label: 'Authenticator app', verifiedAt: '2026-10-25T09:00:00Z', lastUsedAt: null }],
            recoveryCodesLeft: 10,
          }),
      ],
      'GET /api/v1/me/trusted-devices': empty,
      'POST /api/v1/me/mfa/totp/enrol': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Please confirm it is you to continue with this action.'),
        () =>
          json(200, {
            secret: 'ABCDEFGHIJKLMNOP',
            otpauthUri: 'otpauth://totp/x',
            qrImage: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
          }),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { verifiedAt: '2026-10-25T09:00:00Z', expiresInSeconds: 600 }),
      'POST /api/v1/me/mfa/totp/confirm': () => json(200, { recoveryCodes: codes }),
    });
    renderApp('/security');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Set up an authenticator app' }));
    // Without two-factor yet, the confirmation is the password.
    await user.type(await screen.findByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByAltText('QR code to scan with your authenticator app')).toBeInTheDocument();
    expect(screen.getByText('ABCD EFGH IJKL MNOP')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Code'), '654321');
    await user.click(screen.getByRole('button', { name: 'Turn on two-factor sign-in' }));

    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    await user.click(screen.getByRole('button', { name: 'I have saved them' }));
    expect(await screen.findByText(/of 10 recovery codes left/)).toBeInTheDocument();
    expect(screen.getByText('On')).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/auth/step-up')?.body).toEqual({ method: 'PASSWORD', password: 'secret' });
  });

  it('asks for a code, not the password, once two-factor is on', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('SUPERADMIN', 'Esi', { mfaEnabled: true, mfaRequired: true })),
      'GET /api/v1/grading-scales': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Please confirm it is you to continue with this action.'),
        empty,
      ],
      'POST /api/v1/auth/step-up': () => json(200, { verifiedAt: '2026-10-25T09:00:00Z', expiresInSeconds: 600 }),
    });
    renderAdmin('/grading-scales');
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Code from your authenticator app'), '112233');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('No grading scales yet')).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/auth/step-up')?.body).toEqual({ method: 'TOTP', code: '112233' });
  });
});

describe('a role that needs it', () => {
  it('is reminded while there is time', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () =>
        json(200, me('ADMIN', 'Abena', { mfaRequired: true, mfaGraceUntil: '2099-11-08T09:00:00Z' })),
      'GET /api/v1/academic-years/current': () => problem(404, 'NOT_FOUND', 'No academic year has been set as current yet.'),
    });
    renderAdmin('/');
    expect(await screen.findByText(/Your role needs two-factor sign-in: set it up by 8 Nov 2099/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Good morning, Abena' })).toBeInTheDocument();
  });

  it('sees only Security settings once the time is up', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () =>
        json(200, me('ADMIN', 'Abena', { mfaRequired: true, mfaGraceUntil: '2020-01-01T00:00:00Z' })),
      'GET /api/v1/me/security': () =>
        json(200, { mfaEnabled: false, mfaRequired: true, mfaGraceUntil: '2020-01-01T00:00:00Z', factors: [], recoveryCodesLeft: 0 }),
      'GET /api/v1/me/trusted-devices': empty,
    });
    const router = renderAdmin('/students');
    const user = userEvent.setup();

    expect(await screen.findByText('Set up two-factor sign-in to carry on')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Set it up now' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/security'));
    expect(await screen.findByRole('button', { name: 'Set up an authenticator app' })).toBeInTheDocument();
  });
});
