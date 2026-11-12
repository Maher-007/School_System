/**
 * Bills, from the bursar's side: every bill in a term, and preparing the
 * term's bills.
 *
 * Preparing is a preview first. It lists each pupil's bill and changes
 * nothing; issuing then numbers the bills, charges each pupil's account and
 * freezes them. After that a bill is never edited, only voided, so the
 * preview is where mistakes are caught.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { useCan } from '../../../src/auth/AuthProvider';
import { Dialog } from '../../../src/components/Dialog';
import {
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  SuccessNotice,
  Table,
  TextInput,
  td,
  th,
} from '../../../src/components/ui';
import { formatDate } from '../../../src/lib/format';
import { formatMoney } from '../../../src/lib/money';
import { useClasses } from '../../../src/lib/lookups';
import { partsText, usePlans } from './PlansPage';
import { BillStatus, TermFields, useTermChoice } from '../../../src/pages/fees/shared';

const STATUSES = [
  ['', 'Every bill'],
  ['ISSUED', 'Unpaid'],
  ['PARTIALLY_PAID', 'Part paid'],
  ['PAID', 'Paid'],
  ['VOID', 'Void'],
] as const;

function useTermClasses(choice: ReturnType<typeof useTermChoice>) {
  const classes = useClasses(choice.yearId);
  return (classes.data?.data ?? []).filter((c) => !choice.period || c.levelId === choice.period.levelId);
}

export function FeesPage() {
  const can = useCan();
  const choice = useTermChoice();
  const classes = useTermClasses(choice);
  const [classGroupId, setClassGroupId] = useState('');
  const [status, setStatus] = useState<(typeof STATUSES)[number][0]>('');
  const classId = classes.some((c) => c.id === classGroupId) ? classGroupId : '';

  const invoices = useQuery({
    queryKey: ['invoices', choice.periodId, classId, status],
    queryFn: () =>
      call(() =>
        api.GET('/api/v1/invoices', {
          params: {
            query: { academicPeriodId: choice.periodId, classGroupId: classId || undefined, status: status || undefined },
          },
        }),
      ),
    enabled: Boolean(choice.periodId),
  });
  const list = invoices.data?.data ?? [];
  const live = list.filter((i) => i.status !== 'VOID');
  const sum = (pick: (i: Schemas['InvoiceOut']) => number) => live.reduce((total, i) => total + pick(i), 0);

  return (
    <>
      <PageHeader
        title="Fees"
        description="Each pupil’s bill for the term, and what has been paid against it."
        actions={
          <>
            {can('finance.reports.read') && (
              <Link to="/fees/reports" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Reports
              </Link>
            )}
            {(can('refunds.approve') || can('adjustments.approve')) && (
              <Link to="/fees/approvals" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Approvals
              </Link>
            )}
            {can('discounts.manage') && (
              <Link to="/fees/discounts" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Discounts
              </Link>
            )}
            {can('invoices.issue') && (
              <Link to="/fees/plans" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Payment plans
              </Link>
            )}
            {can('fee_items.manage') && (
              <Link to="/fees/price-list" className="rounded-md px-3.5 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
                Price list
              </Link>
            )}
            {can('invoices.issue') && (
              <Link to="/fees/billing" className="rounded-md bg-brand-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-brand-800">
                Prepare bills
              </Link>
            )}
          </>
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <TermFields choice={choice} />
        <SelectInput label="Class" value={classId} onChange={(e) => setClassGroupId(e.target.value)}>
          <option value="">Every class</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Showing" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
          {STATUSES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
      </div>

      <ErrorNotice error={choice.error} />
      {(choice.loading || (invoices.isPending && Boolean(choice.periodId))) && <Loading />}
      <ErrorNotice error={invoices.error} onRetry={() => invoices.refetch()} />
      {invoices.data && list.length === 0 && (
        <EmptyState title="No bills for this term yet">
          {can('invoices.issue') ? (
            <Link to="/fees/billing" className="font-semibold text-brand-700 underline">
              Prepare this term’s bills
            </Link>
          ) : (
            'They appear here once the bursar issues them.'
          )}
        </EmptyState>
      )}
      {list.length > 0 && (
        <Card>
          <Table
            head={
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Pupil</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Paid</th>
                <th className={`${th} text-right`}>To pay</th>
                <th className={th}>Due</th>
              </tr>
            }
          >
            {list.map((i) => (
              <tr key={i.id}>
                <td className={`${td} font-mono text-xs`}>{i.invoiceNumber ?? 'Draft'}</td>
                <td className={td}>
                  <Link to={`/fees/pupils/${i.studentId}`} className="font-medium text-brand-700 hover:underline">
                    {i.studentName}
                  </Link>
                  <span className="block text-xs text-slate-500">{i.admissionNumber}</span>
                </td>
                <td className={td}>
                  <BillStatus status={i.status} overdue={i.overdue} />
                </td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(i.totalMinor, i.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(i.amountPaidMinor, i.currency)}</td>
                <td className={`${td} text-right font-semibold tabular-nums`}>{formatMoney(i.balanceMinor, i.currency)}</td>
                <td className={td}>{formatDate(i.dueDate)}</td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-semibold">
              <td className={td} colSpan={3}>
                {live.length} {live.length === 1 ? 'bill' : 'bills'}
              </td>
              <td className={`${td} text-right tabular-nums`}>{formatMoney(sum((i) => i.totalMinor))}</td>
              <td className={`${td} text-right tabular-nums`}>{formatMoney(sum((i) => i.amountPaidMinor))}</td>
              <td className={`${td} text-right tabular-nums`}>{formatMoney(sum((i) => i.balanceMinor))}</td>
              <td className={td} />
            </tr>
          </Table>
        </Card>
      )}
    </>
  );
}

// ── Preparing a term's bills ────────────────────────────────────────────────

function inDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function BillingPage() {
  const queryClient = useQueryClient();
  const choice = useTermChoice();
  const classes = useTermClasses(choice);
  const [classGroupId, setClassGroupId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [dueDate, setDueDate] = useState(inDays(30));
  const [planId, setPlanId] = useState('');
  const [issued, setIssued] = useState<Schemas['IssuedOut'] | null>(null);
  const plans = usePlans();
  const offered = (plans.data?.data ?? []).filter((p) => !p.levelId || p.levelId === choice.period?.levelId);
  const plan = offered.find((p) => p.id === planId);
  const classId = classes.some((c) => c.id === classGroupId) ? classGroupId : '';
  const target = { academicPeriodId: choice.periodId, classGroupId: classId || null };

  const preview = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/invoices/generate', { body: { ...target, dryRun: true } })),
    onMutate: () => setIssued(null),
  });
  const issue = useMutation({
    // Drafts first, exactly as previewed; then number and charge them.
    mutationFn: async () => {
      await call(() => api.POST('/api/v1/invoices/generate', { body: { ...target, dryRun: false } }));
      return call(() =>
        api.POST('/api/v1/invoices/issue', { body: { ...target, dueDate, instalmentPlanId: plan?.id ?? null } }),
      );
    },
    onSuccess: (result) => {
      setIssued(result);
      setConfirming(false);
      preview.reset();
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
    },
  });
  const planned = preview.data;
  const forWhom = classId ? (classes.find((c) => c.id === classId)?.name ?? 'this class') : 'every class';

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Prepare bills"
        description="See each pupil’s bill for the term before anything is charged. Issuing numbers the bills and charges them; after that a bill cannot be changed, only voided."
      />
      <form
        className="mb-6 grid items-end gap-3 sm:grid-cols-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          preview.mutate();
        }}
      >
        <TermFields choice={choice} />
        <SelectInput label="Class" value={classId} onChange={(e) => setClassGroupId(e.target.value)}>
          <option value="">Every class</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </SelectInput>
        <Button type="submit" busy={preview.isPending} disabled={!choice.periodId}>
          Preview bills
        </Button>
      </form>

      {issued && (
        <div className="mb-6">
          <SuccessNotice>
            {issued.issued} {issued.issued === 1 ? 'bill' : 'bills'} issued, {formatMoney(issued.totalMinor)} in all.{' '}
            <Link to="/fees" className="underline">
              See the bills
            </Link>
          </SuccessNotice>
        </div>
      )}
      <ErrorNotice error={preview.error} />

      {planned && (
        <div className="space-y-6">
          <Card
            title={`${planned.bills.length} ${planned.bills.length === 1 ? 'bill' : 'bills'} · ${formatMoney(planned.totalMinor, planned.currency)}`}
            actions={
              planned.bills.length > 0 && (
                <Button onClick={() => setConfirming(true)}>
                  Issue {planned.bills.length} {planned.bills.length === 1 ? 'bill' : 'bills'}
                </Button>
              )
            }
          >
            {planned.bills.length === 0 ? (
              <EmptyState title="Nothing to bill">
                Every pupil here is billed for this term already, or no fee on the price list applies to them.
              </EmptyState>
            ) : (
              <Table
                head={
                  <tr>
                    <th className={th}>Pupil</th>
                    <th className={th}>What for</th>
                    <th className={`${th} text-right`}>Discounts</th>
                    <th className={`${th} text-right`}>Bill</th>
                  </tr>
                }
              >
                {planned.bills.map((b) => (
                  <tr key={b.studentId}>
                    <td className={td}>
                      <span className="font-medium text-slate-900">{b.studentName}</span>
                      <span className="block text-xs text-slate-500">
                        {b.admissionNumber}
                        {b.className ? ` · ${b.className}` : ''}
                      </span>
                    </td>
                    <td className={`${td} text-xs text-slate-700`}>
                      {b.lines.map((l) => (
                        <span key={l.feeItemId} className={`mr-3 inline-block ${l.isMandatory ? '' : 'text-slate-400'}`}>
                          {l.description} {formatMoney(l.amountMinor, planned.currency)}
                          {!l.isMandatory && ' (optional)'}
                          {l.discounts.map((d) => (
                            <span key={d.name} className="text-emerald-800">
                              {' '}
                              − {d.name} {formatMoney(d.amountMinor, planned.currency)}
                            </span>
                          ))}
                        </span>
                      ))}
                    </td>
                    <td className={`${td} text-right tabular-nums text-emerald-800`}>
                      {b.discountMinor > 0 ? `−${formatMoney(b.discountMinor, planned.currency)}` : ''}
                    </td>
                    <td className={`${td} text-right font-semibold tabular-nums`}>{formatMoney(b.totalMinor, planned.currency)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Card>
          {planned.skipped.length > 0 && (
            <Card title={`Not billed (${planned.skipped.length})`}>
              <ul className="divide-y divide-slate-100 text-sm">
                {planned.skipped.map((s) => (
                  <li key={s.studentId} className="flex justify-between gap-4 py-2">
                    <span className="text-slate-900">{s.studentName}</span>
                    <span className="text-slate-600">{s.reason}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Dialog open={confirming} title="Issue these bills?" onClose={() => setConfirming(false)}>
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            issue.mutate();
          }}
        >
          <p className="text-sm text-slate-700">
            {planned?.bills.length} bills for {forWhom}, {formatMoney(planned?.totalMinor ?? 0)} in all. Each is numbered and
            charged to the pupil’s account, and any credit they have pays it at once.
          </p>
          <SelectInput label="Payment" value={plan?.id ?? ''} onChange={(e) => setPlanId(e.target.value)}>
            <option value="">In full, by one date</option>
            {offered.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectInput>
          {plan && <p className="text-xs text-slate-600">{partsText(plan)}.</p>}
          <TextInput
            label={plan ? 'First part due' : 'Pay by'}
            type="date"
            required
            min={inDays(0)}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
          <ErrorNotice error={issue.error} shownFields={['dueDate']} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button type="submit" busy={issue.isPending}>
              Issue the bills
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
