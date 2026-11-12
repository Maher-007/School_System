/**
 * Refunds, credits and write-offs, and reversing a payment, over the fake
 * network: asked for on the pupil's account, approved by somebody else after
 * a fresh check, and a bounced cheque reversed.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderAdmin, tokens } from '../../../src/test/app';
import { fakeApi, json, problem } from '../../../src/test/fakeApi';

const BURSAR = [
  'fees.read',
  'payments.record_offline',
  'refunds.request',
  'refunds.approve',
  'adjustments.request',
  'adjustments.approve',
];
const bursar = () => json(200, me('SUPERADMIN', 'Kojo', { id: 'user-me', permissions: BURSAR, mfaEnabled: true }));

const payment = (extra: Record<string, unknown> = {}) => ({
  id: 'pay1',
  receiptNumber: 'RCT-2026-000007',
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  payerName: 'Efua Mensah',
  source: 'OFFLINE',
  method: 'CHEQUE',
  channelDetail: null,
  offlineReference: 'CHQ-77',
  amountMinor: 200000,
  currency: 'GHS',
  paidAt: '2026-10-20T09:00:00Z',
  recordedByName: 'Kojo Asante',
  status: 'CONFIRMED',
  allocations: [{ invoiceNumber: 'INV-2026-000001', amountMinor: 150000 }],
  unallocatedMinor: 50000,
  balanceAfterMinor: -50000,
  refundedMinor: 0,
  reversedAt: null,
  reversalReason: null,
  ...extra,
});

const bill = {
  id: 'i1',
  invoiceNumber: 'INV-2026-000001',
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  periodName: 'Term 1',
  status: 'PARTIALLY_PAID',
  issueDate: '2026-10-01',
  dueDate: '2026-10-31',
  overdue: false,
  currency: 'GHS',
  subtotalMinor: 150000,
  discountMinor: 0,
  totalMinor: 150000,
  amountPaidMinor: 50000,
  balanceMinor: 100000,
  voidReason: null,
  lines: [],
  instalments: [],
};

const account = (extra: Record<string, unknown> = {}) => ({
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  currency: 'GHS',
  balanceMinor: -50000,
  overdueMinor: 0,
  invoices: [],
  payments: [payment()],
  refunds: [],
  adjustments: [],
  ...extra,
});

const accountRoutes = {
  'POST /api/v1/auth/refresh': tokens,
  'GET /api/v1/me': bursar,
  'GET /api/v1/student-discount-awards': () => json(200, { data: [] }),
};

describe('on a pupil’s account', () => {
  it('asks for a refund of the unused credit, by the means it goes back', async () => {
    const sent = fakeApi({
      ...accountRoutes,
      'GET /api/v1/fee-accounts/s1': () => json(200, account()),
      'POST /api/v1/refunds': () =>
        json(201, { id: 'rf1', refundNumber: 'RFD-2026-000001', status: 'REQUESTED' }),
    });
    renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Refund from RCT-2026-000007' }));
    const dialog = await screen.findByRole('dialog');
    // The unused credit, offered first.
    expect(within(dialog).getByLabelText('Amount (GH₵)')).toHaveValue('500.00');
    expect(within(dialog).getByText(/Up to GH₵ 2,000.00 of this payment can be handed back/)).toBeInTheDocument();
    await user.selectOptions(within(dialog).getByLabelText('Paid back by'), 'MOBILE_MONEY');
    await user.type(within(dialog).getByLabelText('Why'), 'Paid twice by mistake');
    await user.click(within(dialog).getByRole('button', { name: 'Ask for approval' }));

    expect(await screen.findByText(/RFD-2026-000001 is waiting for somebody else/)).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/refunds')?.body).toEqual({
      paymentId: 'pay1',
      amountMinor: 50000,
      method: 'MOBILE_MONEY',
      reason: 'Paid twice by mistake',
    });
  });

  it('reverses a bounced cheque after a fresh check', async () => {
    const sent = fakeApi({
      ...accountRoutes,
      'GET /api/v1/fee-accounts/s1': () => json(200, account()),
      'POST /api/v1/payments/pay1/reverse': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm it is you first.'),
        () => json(200, payment({ status: 'REVERSED', reversalReason: 'The cheque bounced' })),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { stepUpUntil: '2026-10-27T10:10:00Z' }),
    });
    renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Reverse RCT-2026-000007' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Why')).toHaveValue('The cheque bounced');
    await user.click(within(dialog).getByRole('button', { name: 'Reverse the payment' }));
    await user.type(await within(dialog).findByLabelText('Code from your authenticator app'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/RCT-2026-000007 is reversed. What it paid for is owed again/)).toBeInTheDocument();
    expect(sent.filter((s) => s.path === '/api/v1/payments/pay1/reverse').map((s) => s.body)).toEqual([
      { reason: 'The cheque bounced' },
      { reason: 'The cheque bounced' },
    ]);
  });

  it('shows a reversed payment for what it is, and offers nothing more on it', async () => {
    fakeApi({
      ...accountRoutes,
      'GET /api/v1/fee-accounts/s1': () =>
        json(200, account({ payments: [payment({ status: 'REVERSED', reversalReason: 'The cheque bounced', unallocatedMinor: 0, allocations: [] })] })),
    });
    renderAdmin('/fees/pupils/s1');
    expect(await screen.findByText('Reversed: The cheque bounced')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Refund from/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reverse / })).not.toBeInTheDocument();
  });

  it('asks for a write-off of what is left on a bill, and no more', async () => {
    const sent = fakeApi({
      ...accountRoutes,
      'GET /api/v1/fee-accounts/s1': () => json(200, account({ invoices: [bill], payments: [], balanceMinor: 100000 })),
      'POST /api/v1/account-adjustments': () =>
        json(201, { id: 'ad1', adjustmentNumber: 'ADJ-2026-000001', adjustmentType: 'WRITE_OFF', status: 'PENDING' }),
    });
    renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Credit or write off' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'WRITE_OFF');
    const ask = within(dialog).getByRole('button', { name: 'Ask for approval' });
    await user.type(within(dialog).getByLabelText('Amount (GH₵)'), '1,200');
    await user.type(within(dialog).getByLabelText('Why'), 'Family left the country');
    expect(ask).toBeDisabled(); // a write-off names its bill
    await user.selectOptions(within(dialog).getByLabelText('Bill'), 'i1');
    expect(within(dialog).getByText('At most GH₵ 1,000.00 is owed on that bill')).toBeInTheDocument();
    expect(ask).toBeDisabled();
    const amount = within(dialog).getByLabelText('Amount (GH₵)');
    await user.clear(amount);
    await user.type(amount, '1000');
    await user.click(ask);

    expect(await screen.findByText(/Write-off ADJ-2026-000001 is waiting for somebody else/)).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/account-adjustments')?.body).toEqual({
      studentId: 's1',
      adjustmentType: 'WRITE_OFF',
      amountMinor: 100000,
      invoiceId: 'i1',
      reason: 'Family left the country',
    });
  });
});

describe('the second person', () => {
  const refund = (extra: Record<string, unknown> = {}) => ({
    id: 'rf1',
    refundNumber: 'RFD-2026-000001',
    paymentId: 'pay1',
    receiptNumber: 'RCT-2026-000007',
    studentId: 's1',
    studentName: 'Ama Mensah',
    admissionNumber: 'DEMO-001',
    amountMinor: 50000,
    currency: 'GHS',
    method: 'MOBILE_MONEY',
    reason: 'Paid twice by mistake',
    status: 'REQUESTED',
    requestedById: 'someone-else',
    requestedByName: 'Abena Owusu',
    requestedAt: '2026-10-27T08:00:00Z',
    approvedByName: null,
    approvedAt: null,
    rejectedByName: null,
    rejectionReason: null,
    paidOutReference: null,
    processedAt: null,
    ...extra,
  });
  const adjustment = {
    id: 'ad1',
    adjustmentNumber: 'ADJ-2026-000001',
    studentId: 's2',
    studentName: 'Kofi Boateng',
    admissionNumber: 'DEMO-002',
    invoiceNumber: 'INV-2026-000002',
    adjustmentType: 'WRITE_OFF',
    amountMinor: 100000,
    currency: 'GHS',
    reason: 'Family left',
    status: 'PENDING',
    requestedById: 'user-me',
    requestedByName: 'Kojo Asante',
    requestedAt: '2026-10-27T08:30:00Z',
    approvedByName: null,
    approvedAt: null,
    rejectedByName: null,
    rejectionReason: null,
  };

  it('pays out somebody else’s refund after confirming, and cannot approve their own', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      'GET /api/v1/refunds': [() => json(200, { data: [refund()] }), () => json(200, { data: [] })],
      'GET /api/v1/account-adjustments': () => json(200, { data: [adjustment] }),
      'POST /api/v1/refunds/rf1/approve': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm it is you first.'),
        () => json(200, refund({ status: 'COMPLETED' })),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { stepUpUntil: '2026-10-27T10:10:00Z' }),
    });
    renderAdmin('/fees/approvals');
    const user = userEvent.setup();

    const theirs = await screen.findByRole('region', { name: 'Refund GH₵ 500.00 · Ama Mensah' });
    const mine = screen.getByRole('region', { name: 'Write-off GH₵ 1,000.00 · Kofi Boateng' });
    expect(within(mine).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(mine).getByText(/you asked, so somebody else approves it/)).toBeInTheDocument();

    await user.click(within(theirs).getByRole('button', { name: 'Approve and pay out' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Transfer, mobile money or cheque number/), 'MoMo 0244 123 456');
    await user.click(within(dialog).getByRole('button', { name: 'Approve and pay out' }));
    await user.type(await within(dialog).findByLabelText('Code from your authenticator app'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/GH₵ 500.00 refunded to Ama Mensah’s payer/)).toBeInTheDocument();
    const approvals = sent.filter((s) => s.path === '/api/v1/refunds/rf1/approve');
    expect(approvals).toHaveLength(2);
    expect(approvals[1]!.body).toEqual({ paidOutReference: 'MoMo 0244 123 456' });
  });

  it('turns one down with a reason, no fresh check needed', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      'GET /api/v1/refunds': () => json(200, { data: [refund()] }),
      'GET /api/v1/account-adjustments': () => json(200, { data: [] }),
      'POST /api/v1/refunds/rf1/reject': () => json(200, refund({ status: 'REJECTED' })),
    });
    renderAdmin('/fees/approvals');
    const user = userEvent.setup();

    const card = await screen.findByRole('region', { name: 'Refund GH₵ 500.00 · Ama Mensah' });
    await user.click(within(card).getByRole('button', { name: 'Turn down' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why'), 'Keep it as credit for next term');
    await user.click(within(dialog).getByRole('button', { name: 'Turn it down' }));
    await waitFor(() =>
      expect(sent.find((s) => s.path === '/api/v1/refunds/rf1/reject')?.body).toEqual({
        reason: 'Keep it as credit for next term',
      }),
    );
    expect(await screen.findByText('Refund RFD-2026-000001 was turned down.')).toBeInTheDocument();
  });
});
