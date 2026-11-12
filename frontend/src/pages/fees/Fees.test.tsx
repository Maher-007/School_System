/**
 * The fees screens over the fake network: what each role is offered, bills
 * previewed before they are issued, a payment recorded and receipted, a bill
 * voided after a fresh check, and a parent's view by reference.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderAdmin, renderApp, tokens } from '../../test/app';
import { fakeApi, json, problem } from '../../test/fakeApi';

const BURSAR = [
  'fees.read',
  'fee_items.manage',
  'invoices.issue',
  'invoices.void',
  'payments.record_offline',
  'finance.reports.read',
];

const year = { id: 'y1', name: '2026/2027', isCurrent: true, startDate: '2026-09-07', endDate: '2027-07-23', status: 'OPEN' };
const period = {
  id: 'p1',
  academicYearId: 'y1',
  levelId: 'l1',
  periodType: 'TERM',
  sequence: 1,
  name: 'Term 1',
  startDate: '2026-09-07',
  endDate: '2026-12-18',
  status: 'OPEN',
};
const level = { id: 'l1', code: 'JHS', name: 'Junior High', periodType: 'TERM', periodsPerYear: 3, sortOrder: 1, isActive: true };
const lookups = {
  'GET /api/v1/academic-years': () => json(200, { data: [year] }),
  'GET /api/v1/academic-periods': () => json(200, { data: [period] }),
  'GET /api/v1/levels': () => json(200, { data: [level] }),
  'GET /api/v1/class-groups': () => json(200, { data: [{ id: 'c1', levelId: 'l1', name: 'JHS 1A' }] }),
  'GET /api/v1/year-groups': () => json(200, { data: [] }),
  'GET /api/v1/instalment-plans': () => json(200, { data: [] }),
};

const line = (description: string, amount: number, optedIn = true) => ({
  description,
  categoryName: description,
  quantity: 1,
  unitAmountMinor: amount,
  grossAmountMinor: amount,
  discountMinor: 0,
  discounts: [],
  netAmountMinor: amount,
  isMandatory: optedIn,
  optedIn,
});

const invoice = {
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
  lines: [line('Tuition', 150000), line('Excursion', 5000, false)],
  instalments: [{ sequence: 1, dueDate: '2026-10-31', amountMinor: 150000, amountPaidMinor: 50000, status: 'PARTIALLY_PAID' }],
};

const payment = {
  id: 'pay1',
  receiptNumber: 'RCT-2026-000007',
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  payerName: 'Efua Mensah',
  source: 'OFFLINE',
  method: 'BANK_TRANSFER',
  channelDetail: 'GCB Accra',
  offlineReference: 'SLIP-77',
  amountMinor: 50000,
  currency: 'GHS',
  paidAt: '2026-10-20T09:00:00Z',
  recordedByName: 'Kojo Asante',
  status: 'CONFIRMED',
  allocations: [{ invoiceNumber: 'INV-2026-000001', amountMinor: 50000 }],
  unallocatedMinor: 0,
  balanceAfterMinor: 100000,
  refundedMinor: 0,
  reversedAt: null,
  reversalReason: null,
};

const account = (extra = {}) => ({
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  currency: 'GHS',
  balanceMinor: 100000,
  overdueMinor: 0,
  invoices: [invoice],
  payments: [payment],
  refunds: [],
  adjustments: [],
  ...extra,
});

describe('who is offered what', () => {
  it('shows Fees only to a role that may read them, and money-moving actions only to the bursar', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena', { permissions: ['fees.read'] })),
      'GET /api/v1/fee-accounts/s1': () => json(200, account()),
      'GET /api/v1/academic-years/current': () => json(200, year),
    });
    renderAdmin('/fees/pupils/s1');

    expect(await screen.findByRole('heading', { name: 'Ama Mensah' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fees' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record a payment' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Void/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show the ledger' })).not.toBeInTheDocument();
  });

  it('keeps an administrator without the permission off the fees pages', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('ADMIN', 'Abena')),
      'GET /api/v1/academic-years/current': () => json(200, year),
    });
    const router = renderAdmin('/fees/billing');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(screen.queryByRole('link', { name: 'Fees' })).not.toBeInTheDocument();
  });
});

describe('the bursar', () => {
  const bursar = () => json(200, me('SUPERADMIN', 'Kojo', { permissions: BURSAR, mfaEnabled: true }));

  it('previews a term’s bills, then issues exactly those', async () => {
    const plan = {
      dryRun: true,
      currency: 'GHS',
      totalMinor: 380000,
      bills: [
        {
          studentId: 's1',
          studentName: 'Ama Mensah',
          admissionNumber: 'DEMO-001',
          className: 'JHS 1A',
          subtotalMinor: 150000,
          discountMinor: 0,
          totalMinor: 150000,
          lines: [
            { feeItemId: 'f1', description: 'Tuition', categoryName: 'Tuition', amountMinor: 150000, isMandatory: true, discountMinor: 0, discounts: [] },
            { feeItemId: 'f4', description: 'Excursion', categoryName: 'Excursion', amountMinor: 5000, isMandatory: false, discountMinor: 0, discounts: [] },
          ],
        },
        {
          studentId: 's2',
          studentName: 'Kofi Boateng',
          admissionNumber: 'DEMO-002',
          className: 'JHS 1A',
          subtotalMinor: 230000,
          discountMinor: 0,
          totalMinor: 230000,
          lines: [{ feeItemId: 'f1', description: 'Tuition', categoryName: 'Tuition', amountMinor: 150000, isMandatory: true, discountMinor: 0, discounts: [] }],
        },
      ],
      skipped: [{ studentId: 's3', studentName: 'Esi Owusu', reason: 'Already billed for this term' }],
    };
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      ...lookups,
      'POST /api/v1/invoices/generate': () => json(200, plan),
      'POST /api/v1/invoices/issue': () => json(200, { issued: 2, totalMinor: 380000 }),
    });
    renderAdmin('/fees/billing');
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByLabelText('Term')).toHaveValue('p1'));
    await user.click(screen.getByRole('button', { name: 'Preview bills' }));
    expect(await screen.findByText('2 bills · GH₵ 3,800.00')).toBeInTheDocument();
    expect(screen.getByText(/Excursion GH₵ 50.00 \(optional\)/)).toBeInTheDocument();
    expect(screen.getByText('Already billed for this term')).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/invoices/generate')?.body).toEqual({
      academicPeriodId: 'p1',
      classGroupId: null,
      dryRun: true,
    });

    await user.click(screen.getByRole('button', { name: 'Issue 2 bills' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Issue the bills' }));
    expect(await screen.findByText(/2 bills issued, GH₵ 3,800.00 in all/)).toBeInTheDocument();

    const writes = sent.filter((s) => s.method === 'POST' && s.path.startsWith('/api/v1/invoices'));
    expect(writes.map((s) => [s.path, (s.body as { dryRun?: boolean }).dryRun])).toEqual([
      ['/api/v1/invoices/generate', true],
      ['/api/v1/invoices/generate', false],
      ['/api/v1/invoices/issue', undefined],
    ]);
    expect((writes[2]!.body as { instalmentPlanId: string | null }).instalmentPlanId).toBeNull();
    expect((writes[2]!.body as { dueDate: string }).dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('records a deposit slip and lands on its receipt', async () => {
    const after = { ...payment, id: 'pay2', receiptNumber: 'RCT-2026-000008', amountMinor: 125050 };
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      'GET /api/v1/fee-accounts/s1': [() => json(200, account()), () => json(200, account({ payments: [after, payment] }))],
      'GET /api/v1/student-discount-awards': () => json(200, { data: [] }),
      'POST /api/v1/payments/offline': () => json(201, after),
    });
    const router = renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Record a payment' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Amount (GH₵)'), '1,250.50');
    await user.selectOptions(within(dialog).getByLabelText('Paid by'), 'BANK_TRANSFER');
    await user.type(within(dialog).getByLabelText('Paid in by'), 'Efua Mensah');
    const record = within(dialog).getByRole('button', { name: 'Record GH₵ 1,250.50' });
    expect(record).toBeDisabled(); // a bank deposit needs its slip number
    await user.type(within(dialog).getByLabelText('Slip, cheque or transaction number'), 'SLIP-78');
    await user.click(record);

    await waitFor(() => expect(router.state.location.pathname).toBe('/fees/pupils/s1/receipts/pay2'));
    expect(await screen.findByRole('region', { name: 'Receipt RCT-2026-000008' })).toBeInTheDocument();
    expect(sent.find((s) => s.path === '/api/v1/payments/offline')?.body).toMatchObject({
      studentId: 's1',
      amountMinor: 125050,
      method: 'BANK_TRANSFER',
      offlineReference: 'SLIP-78',
      payerName: 'Efua Mensah',
      paidAt: null,
    });
  });

  it('voids a bill after confirming it is them', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      'GET /api/v1/fee-accounts/s1': () => json(200, account()),
      'GET /api/v1/student-discount-awards': () => json(200, { data: [] }),
      'POST /api/v1/invoices/i1/void': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm it is you first.'),
        () => json(200, { ...invoice, status: 'VOID', voidReason: 'Billed to the wrong class' }),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { stepUpUntil: '2026-10-26T10:10:00Z' }),
    });
    renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Void INV-2026-000001' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Why'), 'Billed to the wrong class');
    await user.click(within(dialog).getByRole('button', { name: 'Void the bill' }));

    await user.type(await within(dialog).findByLabelText('Code from your authenticator app'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(sent.filter((s) => s.path === '/api/v1/invoices/i1/void')).toHaveLength(2));
    expect(sent.filter((s) => s.path === '/api/v1/invoices/i1/void')[1]!.body).toEqual({
      reason: 'Billed to the wrong class',
    });
  });

  it('adds a fee from what a person types, and says why a billed price cannot change', async () => {
    const tuition = {
      id: 'f1',
      feeCategoryId: 'cat1',
      name: 'Tuition',
      description: null,
      amountMinor: 150000,
      currency: 'GHS',
      frequency: 'PER_PERIOD',
      academicYearId: null,
      academicPeriodId: null,
      levelId: 'l1',
      yearGroupId: null,
      classGroupId: null,
      boardingApplicability: 'ALL',
      newStudentsOnly: false,
      isMandatory: true,
      isActive: true,
    };
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar,
      ...lookups,
      'GET /api/v1/fee-categories': () =>
        json(200, { data: [{ id: 'cat2', code: 'EXCURSION', name: 'Excursion', description: null, isSystem: true, isActive: true }] }),
      'GET /api/v1/fee-items': () => json(200, { data: [tuition] }),
      'POST /api/v1/fee-items': () => json(201, { ...tuition, id: 'f9' }),
      'PATCH /api/v1/fee-items/f1': () =>
        problem(409, 'STATE_INVALID', 'This price is on issued bills. Add a new fee and switch this one off.'),
    });
    renderAdmin('/fees/price-list');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add a fee' }));
    let dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Kind of fee'), 'cat2');
    await user.type(within(dialog).getByLabelText('Name on the bill'), 'Cape Coast trip');
    await user.type(within(dialog).getByLabelText('Amount (GH₵)'), '50.5');
    await user.click(within(dialog).getByLabelText(/Optional/));
    await user.click(within(dialog).getByRole('button', { name: 'Add the fee' }));
    await waitFor(() =>
      expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/fee-items')?.body).toMatchObject({
        feeCategoryId: 'cat2',
        name: 'Cape Coast trip',
        amountMinor: 5050,
        isMandatory: false,
        boardingApplicability: 'ALL',
      }),
    );

    await user.click(await screen.findByRole('button', { name: 'Change Tuition' }));
    dialog = await screen.findByRole('dialog');
    const amount = within(dialog).getByLabelText('Amount (GH₵)');
    await user.clear(amount);
    await user.type(amount, '1600');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/Add a new fee and switch this one off/)).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'PATCH')?.body).toEqual({ amountMinor: 160000 });
  });
});

describe('a parent', () => {
  it('reads a child’s fees by reference: what is owed, what is optional, what was received', async () => {
    const child = {
      ref: 'stu_AbC123',
      firstName: 'Ama',
      lastName: 'Mensah',
      displayName: 'Ama',
      admissionNumber: 'DEMO-001',
      status: 'ACTIVE',
      boardingStatus: 'DAY',
      level: { code: 'JHS', name: 'Junior High' },
    };
    const { id: _id, studentId: _s, studentName: _n, admissionNumber: _a, voidReason: _v, ...bill } = invoice;
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('PARENT', 'Efua', { permissions: ['fees.read'] })),
      'GET /api/v1/me/children': () => json(200, { data: [child] }),
      'GET /api/v1/me/children/stu_AbC123/fees': () =>
        json(200, {
          studentRef: 'stu_AbC123',
          studentName: 'Ama Mensah',
          currency: 'GHS',
          balanceMinor: 100000,
          overdueMinor: 0,
          invoices: [{ ...bill, ref: 'inv_Qw3' }],
          payments: [
            {
              receiptNumber: 'RCT-2026-000007',
              payerName: 'Efua Mensah',
              method: 'MOBILE_MONEY',
              status: 'CONFIRMED',
              refundedMinor: 0,
              amountMinor: 60000,
              currency: 'GHS',
              paidAt: '2026-10-20T09:00:00Z',
              allocations: [{ invoiceNumber: 'INV-2026-000001', amountMinor: 50000 }],
            },
          ],
        }),
    });
    const router = renderApp('/');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: 'Fees →' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/children/stu_AbC123/fees'));
    expect(await screen.findByText('GH₵ 1,000.00 owing')).toBeInTheDocument();
    expect(screen.getByText('(optional, not charged)')).toBeInTheDocument();
    expect(screen.getByText(/INV-2026-000001 \(GH₵ 500.00\), GH₵ 100.00 kept as credit/)).toBeInTheDocument();
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    expect(sent.filter((s) => uuid.test(s.path))).toEqual([]);
  });
});
