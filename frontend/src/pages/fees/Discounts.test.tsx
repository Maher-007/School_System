/**
 * Discounts, scholarships and payment plans over the fake network: two
 * people for every award, values read the way people type them, and bills
 * that show what was taken off.
 */

import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { me, renderAdmin, renderApp, tokens } from '../../test/app';
import { fakeApi, json, problem } from '../../test/fakeApi';
import { parsePercent } from '../../../admin/pages/fees/DiscountsPage';
import { worthText } from './shared';

const BURSAR = ['fees.read', 'invoices.issue', 'fee_items.manage', 'discounts.manage', 'payments.record_offline'];
const bursar = (id = 'user-SUPERADMIN') => () =>
  json(200, me('SUPERADMIN', 'Kojo', { id, permissions: BURSAR, mfaEnabled: true }));

const award = (extra: Record<string, unknown> = {}) => ({
  id: 'aw1',
  studentId: 's1',
  studentName: 'Ama Mensah',
  admissionNumber: 'DEMO-001',
  schemeId: 'sc1',
  schemeName: 'Old Students Scholarship',
  kind: 'SCHOLARSHIP',
  calcMethod: 'PERCENT',
  percentBp: 5000,
  amountMinor: null,
  maxAmountMinor: null,
  validFromPeriodId: 'p1',
  validFromName: 'Term 1 2026/2027',
  validToPeriodId: null,
  validToName: null,
  reason: 'Top of the entrance exam',
  status: 'PENDING',
  requestedById: 'someone-else',
  requestedByName: 'Abena Owusu',
  requestedAt: '2026-10-26T09:00:00Z',
  approvedByName: null,
  approvedAt: null,
  revokedByName: null,
  revokedAt: null,
  revokeReason: null,
  ...extra,
});

describe('values as people type them', () => {
  it('reads percentages into basis points, and refuses what is not one', () => {
    expect(parsePercent('50')).toBe(5000);
    expect(parsePercent('12.5%')).toBe(1250);
    expect(parsePercent('100')).toBe(10000);
    expect(parsePercent('0')).toBeNull();
    expect(parsePercent('120')).toBeNull();
    expect(parsePercent('3.333')).toBeNull();
  });

  it('says what a scheme is worth', () => {
    expect(worthText({ calcMethod: 'PERCENT', percentBp: 5000, maxAmountMinor: null, fixedAmountMinor: null })).toBe('50% off');
    expect(worthText({ calcMethod: 'PERCENT', percentBp: 2500, maxAmountMinor: 50000, fixedAmountMinor: null })).toBe(
      '25% off, at most GH₵ 500.00 a bill',
    );
    expect(worthText({ calcMethod: 'FIXED', percentBp: null, maxAmountMinor: null, amountMinor: 60000 })).toBe(
      'GH₵ 600.00 off each bill',
    );
  });
});

describe('two people for every award', () => {
  it('approves somebody else’s request after confirming it is them', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar(),
      'GET /api/v1/student-discount-awards': [
        () => json(200, { data: [award(), award({ id: 'aw2', studentName: 'Kofi Boateng', requestedById: 'user-SUPERADMIN' })] }),
        () => json(200, { data: [award({ id: 'aw2', studentName: 'Kofi Boateng', requestedById: 'user-SUPERADMIN' })] }),
      ],
      'POST /api/v1/student-discount-awards/aw1/approve': [
        () => problem(403, 'STEP_UP_REQUIRED', 'Confirm it is you first.'),
        () => json(200, award({ status: 'APPROVED', approvedByName: 'Kojo Asante' })),
      ],
      'POST /api/v1/auth/step-up': () => json(200, { stepUpUntil: '2026-10-26T10:10:00Z' }),
    });
    renderAdmin('/fees/discounts');
    const user = userEvent.setup();

    const theirs = await screen.findByRole('region', { name: 'Ama Mensah · Old Students Scholarship' });
    const mine = screen.getByRole('region', { name: 'Kofi Boateng · Old Students Scholarship' });
    // What I asked for, somebody else approves.
    expect(within(mine).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(mine).getByText(/you asked, so somebody else approves it/)).toBeInTheDocument();
    expect(within(theirs).getByText('50% off')).toBeInTheDocument();

    await user.click(within(theirs).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await user.type(await within(dialog).findByLabelText('Code from your authenticator app'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText(/is approved. Bills prepared from now on carry it/)).toBeInTheDocument();
    expect(sent.filter((s) => s.path === '/api/v1/student-discount-awards/aw1/approve')).toHaveLength(2);
  });

  it('asks for a discount from the pupil’s account, with the pupil’s own percentage', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar(),
      'GET /api/v1/fee-accounts/s1': () =>
        json(200, {
          studentId: 's1',
          studentName: 'Ama Mensah',
          admissionNumber: 'DEMO-001',
          currency: 'GHS',
          balanceMinor: 0,
          overdueMinor: 0,
          invoices: [],
          payments: [],
          refunds: [],
          adjustments: [],
        }),
      'GET /api/v1/student-discount-awards': () => json(200, { data: [] }),
      'GET /api/v1/discount-schemes': () =>
        json(200, {
          data: [
            {
              id: 'sc1',
              name: 'Old Students Scholarship',
              kind: 'SCHOLARSHIP',
              calcMethod: 'PERCENT',
              percentBp: 5000,
              fixedAmountMinor: null,
              maxAmountMinor: null,
              currency: 'GHS',
              sponsorName: null,
              isActive: true,
              feeCategoryIds: [],
            },
          ],
        }),
      'GET /api/v1/academic-periods': () =>
        json(200, {
          data: [
            { id: 'p2', academicYearId: 'y1', levelId: 'l1', periodType: 'TERM', sequence: 2, name: 'Term 2', startDate: '2027-01-05', endDate: '2027-04-01', status: 'PLANNED' },
            { id: 'p1', academicYearId: 'y1', levelId: 'l1', periodType: 'TERM', sequence: 1, name: 'Term 1', startDate: '2026-09-07', endDate: '2026-12-18', status: 'OPEN' },
          ],
        }),
      'GET /api/v1/academic-years': () => json(200, { data: [{ id: 'y1', name: '2026/2027', isCurrent: true }] }),
      'POST /api/v1/student-discount-awards': () => json(201, award()),
    });
    renderAdmin('/fees/pupils/s1');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Give a discount' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Scheme'), 'sc1');
    await user.type(within(dialog).getByLabelText(/Own percentage/), '25');
    // Terms in date order, named with their year.
    const from = within(dialog).getByLabelText('From');
    expect(within(from).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Choose a term…',
      'Term 1, 2026/2027',
      'Term 2, 2026/2027',
    ]);
    await user.selectOptions(from, 'p1');
    await user.type(within(dialog).getByLabelText('Why'), 'Second sibling at the school');
    await user.click(within(dialog).getByRole('button', { name: 'Ask for approval' }));

    expect(await screen.findByText(/is waiting for somebody else to approve it/)).toBeInTheDocument();
    expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/student-discount-awards')?.body).toEqual({
      studentId: 's1',
      discountSchemeId: 'sc1',
      validFromPeriodId: 'p1',
      validToPeriodId: null,
      overridePercentBp: 2500,
      overrideAmountMinor: null,
      reason: 'Second sibling at the school',
    });
  });

  it('makes a scheme from a percentage, a cap and the fees it covers', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar(),
      'GET /api/v1/student-discount-awards': () => json(200, { data: [] }),
      'GET /api/v1/discount-schemes': () => json(200, { data: [] }),
      'GET /api/v1/fee-categories': () =>
        json(200, { data: [{ id: 'cat1', code: 'TUITION', name: 'Tuition', description: null, isSystem: true, isActive: true }] }),
      'POST /api/v1/discount-schemes': () => json(201, {}),
    });
    renderAdmin('/fees/discounts');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Schemes' }));
    await user.click(await screen.findByRole('button', { name: 'New scheme' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Staff child');
    await user.selectOptions(within(dialog).getByLabelText('Kind'), 'STAFF_CHILD');
    await user.type(within(dialog).getByLabelText('Percentage'), '12.5');
    await user.type(within(dialog).getByLabelText(/At most, per bill/), '500');
    await user.click(within(dialog).getByLabelText('Tuition'));
    await user.click(within(dialog).getByRole('button', { name: 'Make the scheme' }));

    await waitFor(() =>
      expect(sent.find((s) => s.method === 'POST' && s.path === '/api/v1/discount-schemes')?.body).toEqual({
        name: 'Staff child',
        kind: 'STAFF_CHILD',
        calcMethod: 'PERCENT',
        percentBp: 1250,
        fixedAmountMinor: null,
        maxAmountMinor: 50000,
        sponsorName: null,
        feeCategoryIds: ['cat1'],
      }),
    );
  });
});

describe('payment plans', () => {
  it('will not make a plan whose parts do not come to the whole', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': bursar(),
      'GET /api/v1/instalment-plans': () => json(200, { data: [] }),
      'GET /api/v1/levels': () => json(200, { data: [] }),
      'POST /api/v1/instalment-plans': () => json(201, {}),
    });
    renderAdmin('/fees/plans');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'New plan' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Three parts');
    await user.click(within(dialog).getByRole('button', { name: 'Add a part' }));
    const make = within(dialog).getByRole('button', { name: 'Make the plan' });
    // The new part has no share yet, so the plan cannot be made.
    expect(make).toBeDisabled();

    const first = within(dialog).getByLabelText('Part 1: share (%)');
    await user.clear(first);
    await user.type(first, '40');
    await user.type(within(dialog).getByLabelText('Part 3: share (%)'), '20');
    expect(within(dialog).getByText(/The parts come to 110%/)).toBeInTheDocument();
    expect(make).toBeDisabled();

    const second = within(dialog).getByLabelText('Part 2: share (%)');
    await user.clear(second);
    await user.type(second, '40');
    expect(make).toBeEnabled();
    await user.click(make);

    await waitFor(() =>
      expect(sent.find((s) => s.path === '/api/v1/instalment-plans' && s.method === 'POST')?.body).toEqual({
        name: 'Three parts',
        levelId: null,
        splits: [
          { percentBp: 4000, dueOffsetDays: 0 },
          { percentBp: 4000, dueOffsetDays: 30 },
          { percentBp: 2000, dueOffsetDays: 60 },
        ],
      }),
    );
  });
});

describe('a bill with a discount', () => {
  it('shows the full price, what each award took off, and the total after', async () => {
    fakeApi({
      'POST /api/v1/auth/refresh': tokens,
      'GET /api/v1/me': () => json(200, me('STUDENT', 'Ama', { permissions: ['fees.read'] })),
      'GET /api/v1/me/fees': () =>
        json(200, {
          studentRef: 'stu_x',
          studentName: 'Ama Mensah',
          currency: 'GHS',
          balanceMinor: 75000,
          overdueMinor: 0,
          payments: [],
          invoices: [
            {
              ref: 'inv_x',
              invoiceNumber: 'INV-2026-000003',
              periodName: 'Term 1',
              status: 'ISSUED',
              issueDate: '2026-10-01',
              dueDate: '2026-12-01',
              overdue: false,
              currency: 'GHS',
              subtotalMinor: 150000,
              discountMinor: 75000,
              totalMinor: 75000,
              amountPaidMinor: 0,
              balanceMinor: 75000,
              lines: [
                {
                  description: 'Tuition',
                  categoryName: 'Tuition',
                  quantity: 1,
                  unitAmountMinor: 150000,
                  grossAmountMinor: 150000,
                  discountMinor: 75000,
                  discounts: [{ name: 'Old Students Scholarship', amountMinor: 75000 }],
                  netAmountMinor: 75000,
                  isMandatory: true,
                  optedIn: true,
                },
              ],
              instalments: [
                { sequence: 1, dueDate: '2026-11-01', amountMinor: 37500, amountPaidMinor: 0, status: 'PENDING' },
                { sequence: 2, dueDate: '2026-12-01', amountMinor: 37500, amountPaidMinor: 0, status: 'PENDING' },
              ],
            },
          ],
        }),
    });
    renderApp('/my-fees');

    const bill = await screen.findByRole('article', { name: 'Bill INV-2026-000003' });
    expect(within(bill).getByText('Old Students Scholarship')).toBeInTheDocument();
    expect(within(bill).getAllByText('−GH₵ 750.00')).toHaveLength(2); // on the line, and in the totals
    expect(within(bill).getByText('Before discounts')).toBeInTheDocument();
    expect(within(bill).getByText(/Part 2: GH₵ 375.00 by 1 Dec 2026/)).toBeInTheDocument();
  });
});
