/**
 * Paying online over the fake network: a flagged parent opens a checkout and
 * leaves for the payment service; one key per payment however often Pay is
 * pressed; the result page waits for the server's word; and the office says
 * which guardian may pay.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { me, renderAdmin, renderApp, tokens } from '../../test/app';
import { fakeApi, json, problem } from '../../test/fakeApi';
import { leave } from './PayOnlinePages';

afterEach(() => vi.restoreAllMocks());

const child = (canPayOnline: boolean) => ({
  ref: 'stu_AbC123',
  firstName: 'Ama',
  lastName: 'Mensah',
  displayName: 'Ama',
  admissionNumber: 'DEMO-001',
  status: 'ACTIVE',
  boardingStatus: 'DAY',
  level: { code: 'JHS', name: 'Junior High' },
  canPayOnline,
});

const fees = {
  studentRef: 'stu_AbC123',
  studentName: 'Ama Mensah',
  currency: 'GHS',
  balanceMinor: 100000,
  overdueMinor: 0,
  invoices: [],
  payments: [],
};

const parent = (canPayOnline = true) => ({
  'POST /api/v1/auth/refresh': tokens,
  'GET /api/v1/me': () => json(200, me('PARENT', 'Efua', { permissions: ['fees.read', 'fees.pay'], mfaEnabled: true })),
  'GET /api/v1/me/children': () => json(200, { data: [child(canPayOnline)] }),
  'GET /api/v1/me/children/stu_AbC123/fees': () => json(200, fees),
});

describe('a parent paying online', () => {
  it('opens a checkout for what is owed and leaves for the payment service', async () => {
    const away = vi.spyOn(leave, 'to').mockImplementation(() => {});
    const sent = fakeApi({
      ...parent(),
      'POST /api/v1/payments/initiate': () =>
        json(201, {
          reference: 'PAY-ABC',
          authorizationUrl: 'https://checkout.test/PAY-ABC',
          accessCode: 'AC1',
          expiresAt: '2026-10-27T12:00:00Z',
          status: 'INITIATED',
        }),
    });
    renderApp('/children/stu_AbC123/fees');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Pay online' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Amount (GH₵)')).toHaveValue('1000.00');
    expect(within(dialog).getByText(/never to the school/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Pay GH₵ 1,000.00' }));

    await waitFor(() => expect(away).toHaveBeenCalledWith('https://checkout.test/PAY-ABC'));
    const opened = sent.find((s) => s.path === '/api/v1/payments/initiate');
    expect(opened?.body).toEqual({ studentRef: 'stu_AbC123', amountMinor: 100000, channel: 'MOBILE_MONEY' });
    expect(opened?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sends the same key when Pay is pressed again after a failure, so it pays once', async () => {
    vi.spyOn(leave, 'to').mockImplementation(() => {});
    const sent = fakeApi({
      ...parent(),
      'POST /api/v1/payments/initiate': [
        () => problem(503, 'GATEWAY_UNAVAILABLE', 'The payment service did not answer. Nothing was charged; please try again in a moment.'),
        () => json(201, { reference: 'PAY-ABC', authorizationUrl: 'https://checkout.test/x', accessCode: 'A', expiresAt: '2026-10-27T12:00:00Z', status: 'INITIATED' }),
      ],
    });
    renderApp('/children/stu_AbC123/fees');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Pay online' }));
    const dialog = await screen.findByRole('dialog');
    const pay = within(dialog).getByRole('button', { name: /^Pay GH₵/ });
    await user.click(pay);
    expect(await within(dialog).findByText(/Nothing was charged/)).toBeInTheDocument();
    await user.click(pay);
    await waitFor(() => expect(sent.filter((s) => s.path === '/api/v1/payments/initiate')).toHaveLength(2));
    const keys = sent.filter((s) => s.path === '/api/v1/payments/initiate').map((s) => s.idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('says how to set up two-factor sign-in when the account has none', async () => {
    fakeApi({
      ...parent(),
      'POST /api/v1/payments/initiate': () =>
        problem(403, 'MFA_ENROLMENT_REQUIRED', 'Set up two-factor authentication to continue.'),
    });
    renderApp('/children/stu_AbC123/fees');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Pay online' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^Pay GH₵/ }));
    expect(await within(dialog).findByRole('link', { name: 'Set it up on the Security page' })).toHaveAttribute('href', '/security');
  });

  it('offers nothing to pay with when the school has not set the parent up', async () => {
    fakeApi(parent(false));
    renderApp('/children/stu_AbC123/fees');
    expect(await screen.findByText('GH₵ 1,000.00 owing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pay online' })).not.toBeInTheDocument();
  });
});

describe('the result page', () => {
  const status = (s: string, extra: Record<string, unknown> = {}) => () =>
    json(200, {
      reference: 'PAY-ABC',
      status: s,
      amountMinor: 100000,
      currency: 'GHS',
      studentRef: 'stu_AbC123',
      studentName: 'Ama Mensah',
      channelUsed: 'mobile_money',
      cardBrand: null,
      cardLast4: null,
      receiptNumber: null,
      createdAt: '2026-10-27T11:30:00Z',
      ...extra,
    });

  it('waits for the server’s word, then shows the receipt', async () => {
    fakeApi({
      ...parent(),
      'GET /api/v1/payments/transactions/PAY-ABC': [
        status('PENDING'),
        status('SUCCEEDED', { receiptNumber: 'RCT-2026-000011' }),
      ],
    });
    renderApp('/payments/result?reference=PAY-ABC');
    expect(await screen.findByText(/approve the payment on your phone/)).toBeInTheDocument();
    expect(await screen.findByText(/Paid: GH₵ 1,000.00 for Ama Mensah. Receipt RCT-2026-000011/, {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to the fees' })).toHaveAttribute('href', '/children/stu_AbC123/fees');
  });

  it('says a mismatched amount is with the school, not paid', async () => {
    fakeApi({ ...parent(), 'GET /api/v1/payments/transactions/PAY-ABC': status('AMOUNT_MISMATCH') });
    renderApp('/payments/result?reference=PAY-ABC');
    expect(await screen.findByText('The school is checking this payment.')).toBeInTheDocument();
    expect(screen.queryByText(/^Paid:/)).not.toBeInTheDocument();
  });
});

describe('the office', () => {
  it('says which guardian may pay online', async () => {
    const student = {
      id: 's1',
      admissionNumber: 'DEMO-001',
      firstName: 'Ama',
      middleName: null,
      lastName: 'Mensah',
      dateOfBirth: '2014-03-01',
      gender: 'FEMALE',
      admissionDate: '2025-09-01',
      currentLevelId: 'l1',
      currentProgrammeId: null,
      boardingStatus: 'DAY',
      status: 'ACTIVE',
      exitDate: null,
      homeAddress: null,
      previousSchool: null,
    };
    const guardian = (canMakePayments: boolean) => ({
      id: 'g1',
      userId: 'u9',
      firstName: 'Efua',
      lastName: 'Mensah',
      mobileE164: '+233200000004',
      email: null,
      relationship: 'MOTHER',
      isPrimary: true,
      status: 'ACTIVE',
      canMakePayments,
      receivesFinancialNotifications: true,
    });
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena', { permissions: ['students.read', 'guardian_links.approve'] })),
      'GET /api/v1/students/s1': () => json(200, student),
      'GET /api/v1/levels': () => json(200, { data: [] }),
      'GET /api/v1/students/s1/guardians': [
        () => json(200, { data: [guardian(false)] }),
        () => json(200, { data: [guardian(true)] }),
      ],
      'PATCH /api/v1/student-guardians/g1': () => json(200, guardian(true)),
    });
    renderAdmin('/students/s1');
    const user = userEvent.setup();

    const box = await screen.findByRole('checkbox', { name: 'May pay online' });
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ canMakePayments: true }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'May pay online' })).toBeChecked());
  });
});
