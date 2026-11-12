/**
 * One pupil's fees account, from the bursar's side: what they owe, every
 * bill and payment, and the ledger underneath.
 *
 * Money only ever moves by a new entry: a payment is recorded once and
 * receipted; a wrong bill is voided (with a reason, and a fresh check it is
 * really you), which credits back what it charged. Nothing is edited after
 * the fact, so the account always explains itself.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, call, type Schemas } from '../../../src/api/client';
import { ApiError } from '../../../src/api/errors';
import { useCan } from '../../../src/auth/AuthProvider';
import { Dialog } from '../../../src/components/Dialog';
import { StepUpPrompt, needsStepUp } from '../../../src/components/StepUp';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Loading,
  PageHeader,
  SelectInput,
  SuccessNotice,
  Table,
  TextArea,
  TextInput,
  td,
  th,
} from '../../../src/components/ui';
import { APP_NAME } from '../../../src/config';
import { formatDate, formatDateTime, humanise } from '../../../src/lib/format';
import { balanceText, formatMoney, moneyInput, parseMoney } from '../../../src/lib/money';
import { useAllPeriods, useYears } from '../../../src/lib/lookups';
import { adjustmentName, DecisionBadge } from './ApprovalsPage';
import { AwardsTable, EndAward, parsePercent, useAwards, useSchemes } from './DiscountsPage';
import { partsText, usePlans } from './PlansPage';
import { appliedTo, BillLines, BillStatus, BillTotals, Instalments, METHODS, methodName, worthText } from '../../../src/pages/fees/shared';

type Invoice = Schemas['InvoiceOut'];
type Payment = Schemas['PaymentOut'];

/** What can still be handed back from a payment recorded at the school. */
function refundable(p: Payment, refunds: Schemas['RefundOut'][]): number {
  if (p.source !== 'OFFLINE' || !['CONFIRMED', 'PARTIALLY_REFUNDED'].includes(p.status)) return 0;
  const asked = refunds
    .filter((r) => r.paymentId === p.id && r.status !== 'REJECTED' && r.status !== 'FAILED')
    .reduce((sum, r) => sum + r.amountMinor, 0);
  return p.amountMinor - asked;
}

function useAccount(studentId: string) {
  return useQuery({
    queryKey: ['fee-account', studentId],
    queryFn: () =>
      call(() => api.GET('/api/v1/fee-accounts/{student_id}', { params: { path: { student_id: studentId } } })),
    retry: false,
  });
}

export function AccountPage() {
  const { studentId = '' } = useParams();
  const can = useCan();
  const navigate = useNavigate();
  const account = useAccount(studentId);
  const [paying, setPaying] = useState(false);
  const [voiding, setVoiding] = useState<Invoice | null>(null);
  const [rescheduling, setRescheduling] = useState<Invoice | null>(null);
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const [reversing, setReversing] = useState<Payment | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showLedger, setShowLedger] = useState(false);

  if (account.isPending) return <Loading />;
  if (account.error instanceof ApiError && account.error.status === 404) {
    return (
      <EmptyState title="That pupil could not be found">
        <Link to="/fees" className="font-semibold text-brand-700 underline">
          Back to fees
        </Link>
      </EmptyState>
    );
  }
  if (account.error) return <ErrorNotice error={account.error} onRetry={() => account.refetch()} />;
  const a = account.data;

  return (
    <>
      <Link to="/fees" className="no-print mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title={a.studentName}
        description={
          <>
            {a.admissionNumber} ·{' '}
            <Link to={`/students/${a.studentId}`} className="text-brand-700 hover:underline">
              Pupil record
            </Link>
          </>
        }
        actions={
          <>
            {can('adjustments.request') && (
              <Button variant="secondary" onClick={() => setAdjusting(true)}>
                Credit or write off
              </Button>
            )}
            {can('payments.record_offline') && <Button onClick={() => setPaying(true)}>Record a payment</Button>}
          </>
        }
      />

      {notice && (
        <div className="mb-4">
          <SuccessNotice>{notice}</SuccessNotice>
        </div>
      )}
      <div className="mb-6 grid gap-4 sm:grid-cols-2">
        <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
          <p className="text-xs uppercase tracking-wide text-slate-500">Balance</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{balanceText(a.balanceMinor, a.currency)}</p>
        </div>
        <div className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
          <p className="text-xs uppercase tracking-wide text-slate-500">Past its due date</p>
          <p className={`mt-1 text-2xl font-semibold ${a.overdueMinor > 0 ? 'text-red-700' : 'text-slate-900'}`}>
            {formatMoney(a.overdueMinor, a.currency)}
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Bills">
          {a.invoices.length === 0 && <EmptyState title="No bills yet" />}
          <div className="space-y-5">
            {a.invoices.map((i) => (
              <article key={i.id} aria-label={i.invoiceNumber ?? 'Draft bill'}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">
                      {i.periodName ?? 'Bill'} <span className="font-mono text-xs text-slate-500">{i.invoiceNumber ?? 'Draft'}</span>
                    </p>
                    <p className="text-xs text-slate-600">
                      {i.issueDate ? `Issued ${formatDate(i.issueDate)} · pay by ${formatDate(i.dueDate)}` : 'Not issued yet'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <BillStatus status={i.status} overdue={i.overdue} />
                    {can('invoices.issue') && i.status === 'ISSUED' && i.amountPaidMinor === 0 && (
                      <Button variant="ghost" onClick={() => setRescheduling(i)} aria-label={`Change when ${i.invoiceNumber} is due`}>
                        Change schedule
                      </Button>
                    )}
                    {can('invoices.void') && i.status !== 'VOID' && i.status !== 'DRAFT' && (
                      <Button variant="dangerGhost" onClick={() => setVoiding(i)} aria-label={`Void ${i.invoiceNumber}`}>
                        Void
                      </Button>
                    )}
                  </div>
                </div>
                <div className="mt-2">
                  <BillLines lines={i.lines} currency={i.currency} />
                  <BillTotals bill={i} />
                  <Instalments instalments={i.instalments} currency={i.currency} />
                  {i.voidReason && <p className="mt-1 text-xs text-red-700">Voided: {i.voidReason}</p>}
                </div>
              </article>
            ))}
          </div>
        </Card>

        <Card title="Payments">
          {a.payments.length === 0 && <EmptyState title="No payments yet" />}
          <ul className="divide-y divide-slate-100">
            {a.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">
                    <span className={p.status === 'REVERSED' ? 'line-through' : ''}>{formatMoney(p.amountMinor, p.currency)}</span>{' '}
                    <span className="font-normal text-slate-600">
                      · {p.source === 'GATEWAY' ? 'Online, ' : ''}
                      {methodName(p.method).toLowerCase()}
                      {p.channelDetail ? ` (${p.channelDetail})` : ''}
                    </span>{' '}
                    <PaymentState payment={p} />
                  </p>
                  <p className="text-xs text-slate-600">
                    {formatDateTime(p.paidAt)} · from {p.payerName}
                    {p.offlineReference ? ` · ref ${p.offlineReference}` : ''}
                  </p>
                  {p.status === 'REVERSED' ? (
                    <p className="text-xs text-red-700">Reversed: {p.reversalReason}</p>
                  ) : (
                    <p className="text-xs text-slate-500">Paid {appliedTo(p.allocations, p.unallocatedMinor, p.currency)}</p>
                  )}
                  {p.refundedMinor > 0 && (
                    <p className="text-xs text-slate-500">{formatMoney(p.refundedMinor, p.currency)} handed back</p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <Link
                    to={`/fees/pupils/${a.studentId}/receipts/${p.id}`}
                    className="text-sm font-semibold text-brand-700"
                  >
                    Receipt {p.receiptNumber}
                  </Link>
                  <div className="flex gap-1">
                    {can('refunds.request') && refundable(p, a.refunds) > 0 && (
                      <Button variant="ghost" onClick={() => setRefunding(p)} aria-label={`Refund from ${p.receiptNumber}`}>
                        Refund
                      </Button>
                    )}
                    {can('payments.record_offline') && p.source === 'OFFLINE' && p.status === 'CONFIRMED' &&
                      refundable(p, a.refunds) === p.amountMinor && (
                        <Button variant="dangerGhost" onClick={() => setReversing(p)} aria-label={`Reverse ${p.receiptNumber}`}>
                          Reverse
                        </Button>
                      )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {(a.refunds.length > 0 || a.adjustments.length > 0) && <Corrections account={a} />}

      {can('discounts.manage') && <PupilDiscounts studentId={a.studentId} studentName={a.studentName} />}

      {can('finance.reports.read') && (
        <div className="mt-6">
          {showLedger ? (
            <Ledger studentId={a.studentId} currency={a.currency} />
          ) : (
            <Button variant="secondary" onClick={() => setShowLedger(true)}>
              Show the ledger
            </Button>
          )}
        </div>
      )}

      <Dialog open={paying} title={`Record a payment for ${a.studentName}`} onClose={() => setPaying(false)} wide>
        {paying && (
          <RecordPayment
            studentId={a.studentId}
            onDone={(payment) => navigate(`/fees/pupils/${a.studentId}/receipts/${payment.id}`)}
            onCancel={() => setPaying(false)}
          />
        )}
      </Dialog>
      <Dialog open={voiding !== null} title={`Void bill ${voiding?.invoiceNumber ?? ''}?`} onClose={() => setVoiding(null)}>
        {voiding && <VoidBill invoice={voiding} onDone={() => setVoiding(null)} />}
      </Dialog>
      <Dialog open={refunding !== null} title={`Refund from ${refunding?.receiptNumber ?? 'a payment'}`} onClose={() => setRefunding(null)}>
        {refunding && (
          <AskRefund
            payment={refunding}
            most={refundable(refunding, a.refunds)}
            onDone={(message) => {
              setRefunding(null);
              setNotice(message);
            }}
            onCancel={() => setRefunding(null)}
          />
        )}
      </Dialog>
      <Dialog open={reversing !== null} title={`Reverse ${reversing?.receiptNumber ?? 'this payment'}?`} onClose={() => setReversing(null)}>
        {reversing && (
          <Reverse
            payment={reversing}
            onDone={(message) => {
              setReversing(null);
              setNotice(message);
            }}
          />
        )}
      </Dialog>
      <Dialog open={adjusting} title={`Credit or write off for ${a.studentName}`} onClose={() => setAdjusting(false)}>
        {adjusting && (
          <AskAdjustment
            account={a}
            onDone={(message) => {
              setAdjusting(false);
              setNotice(message);
            }}
            onCancel={() => setAdjusting(false)}
          />
        )}
      </Dialog>
      <Dialog
        open={rescheduling !== null}
        title={`When ${rescheduling?.invoiceNumber ?? 'this bill'} is due`}
        onClose={() => setRescheduling(null)}
      >
        {rescheduling && <Reschedule invoice={rescheduling} onDone={() => setRescheduling(null)} />}
      </Dialog>
    </>
  );
}

function Ledger({ studentId, currency }: { studentId: string; currency: string }) {
  const ledger = useQuery({
    queryKey: ['fee-account', studentId, 'ledger'],
    queryFn: () =>
      call(() => api.GET('/api/v1/fee-accounts/{student_id}/ledger', { params: { path: { student_id: studentId } } })),
  });
  return (
    <Card title="Ledger">
      <p className="mb-3 text-sm text-slate-600">
        Every charge and credit, in order. Entries are never changed or removed; a correction is a new entry.
      </p>
      {ledger.isPending && <Loading />}
      <ErrorNotice error={ledger.error} onRetry={() => ledger.refetch()} />
      {ledger.data && (
        <Table
          head={
            <tr>
              <th className={th}>No.</th>
              <th className={th}>Date</th>
              <th className={th}>What</th>
              <th className={`${th} text-right`}>Charged</th>
              <th className={`${th} text-right`}>Credited</th>
              <th className={`${th} text-right`}>Balance</th>
            </tr>
          }
        >
          {ledger.data.data.map((e) => (
            <tr key={e.entryNumber}>
              <td className={`${td} tabular-nums`}>{e.entryNumber}</td>
              <td className={td}>{formatDate(e.effectiveDate)}</td>
              <td className={td}>
                {e.description}
                <span className="block text-xs text-slate-500">{humanise(e.entryType)}</span>
              </td>
              <td className={`${td} text-right tabular-nums`}>
                {e.direction === 'DEBIT' ? formatMoney(e.amountMinor, currency) : ''}
              </td>
              <td className={`${td} text-right tabular-nums`}>
                {e.direction === 'CREDIT' ? formatMoney(e.amountMinor, currency) : ''}
              </td>
              <td className={`${td} text-right font-semibold tabular-nums`}>{formatMoney(e.balanceAfterMinor, currency)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function RecordPayment({
  studentId,
  onDone,
  onCancel,
}: {
  studentId: string;
  onDone: (payment: Schemas['PaymentOut']) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    amount: '',
    method: 'CASH' as Schemas['RecordPayment']['method'],
    offlineReference: '',
    channelDetail: '',
    payerName: '',
    paidOn: today(),
    notes: '',
  });
  const amountMinor = parseMoney(form.amount);
  const cash = form.method === 'CASH';
  const record = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/payments/offline', {
          body: {
            studentId,
            amountMinor: amountMinor ?? 0,
            method: form.method,
            offlineReference: form.offlineReference.trim() || null,
            channelDetail: form.channelDetail.trim() || null,
            payerName: form.payerName.trim(),
            // Today means now; an earlier day is dated at midday there, so no timezone moves it.
            paidAt: form.paidOn === today() ? null : new Date(`${form.paidOn}T12:00:00`).toISOString(),
            notes: form.notes.trim() || null,
          },
        }),
      ),
    onSuccess: (payment) => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', studentId] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      onDone(payment);
    },
  });
  const error = record.error instanceof ApiError ? record.error : null;
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        record.mutate();
      }}
    >
      <p className="text-sm text-slate-600">It pays the oldest unpaid bill first; anything over is kept as credit.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput
          label="Amount (GH₵)"
          required
          inputMode="decimal"
          value={form.amount}
          onChange={set('amount')}
          error={form.amount && amountMinor === null ? 'Give an amount like 500 or 1,250.50' : error?.fieldError('amountMinor')}
        />
        <SelectInput label="Paid by" value={form.method} onChange={set('method')}>
          {METHODS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
        <TextInput
          label={cash ? 'Reference (optional)' : 'Slip, cheque or transaction number'}
          required={!cash}
          value={form.offlineReference}
          onChange={set('offlineReference')}
          error={error?.fieldError('offlineReference')}
          hint="The same reference cannot be recorded twice."
        />
        <TextInput
          label={form.method === 'MOBILE_MONEY' ? 'Network' : 'Bank or branch (optional)'}
          value={form.channelDetail}
          onChange={set('channelDetail')}
        />
        <TextInput label="Paid in by" required value={form.payerName} onChange={set('payerName')} error={error?.fieldError('payerName')} />
        <TextInput label="Paid on" type="date" required max={today()} value={form.paidOn} onChange={set('paidOn')} />
      </div>
      <TextArea label="Notes (optional)" rows={2} value={form.notes} onChange={set('notes')} />
      <ErrorNotice error={record.error} shownFields={['amountMinor', 'offlineReference', 'payerName']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          busy={record.isPending}
          disabled={amountMinor === null || form.payerName.trim().length < 2 || (!cash && !form.offlineReference.trim())}
        >
          Record {amountMinor ? formatMoney(amountMinor) : 'the payment'}
        </Button>
      </div>
    </form>
  );
}

function VoidBill({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [confirmFirst, setConfirmFirst] = useState(false);
  const voidIt = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/invoices/{invoice_id}/void', {
          params: { path: { invoice_id: invoice.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', invoice.studentId] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      onDone();
    },
    onError: (error) => setConfirmFirst(needsStepUp(error)),
  });

  if (confirmFirst) {
    return (
      <StepUpPrompt
        reason="Voiding a bill takes a charge off a pupil’s account, so it checks it is really you."
        onConfirmed={() => {
          setConfirmFirst(false);
          voidIt.mutate();
        }}
      />
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        voidIt.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        The bill stays on record, marked void, and its {formatMoney(invoice.totalMinor, invoice.currency)} is credited
        back. Anything paid against it becomes credit for the pupil’s next bill.
      </p>
      <TextArea label="Why" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      <ErrorNotice error={needsStepUp(voidIt.error) ? null : voidIt.error} shownFields={['reason']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="danger" busy={voidIt.isPending} disabled={reason.trim().length < 3}>
          Void the bill
        </Button>
      </div>
    </form>
  );
}

function Reschedule({ invoice, onDone }: { invoice: Invoice; onDone: () => void }) {
  const queryClient = useQueryClient();
  const plans = usePlans();
  const [planId, setPlanId] = useState('');
  const [first, setFirst] = useState(invoice.instalments[0]?.dueDate ?? today());
  const plan = plans.data?.data.find((p) => p.id === planId);
  const save = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/invoices/{invoice_id}/instalments', {
          params: { path: { invoice_id: invoice.id } },
          body: plan
            ? { instalmentPlanId: plan.id, firstDueDate: first }
            : { instalments: [{ dueDate: first, amountMinor: invoice.totalMinor }] },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', invoice.studentId] });
      onDone();
    },
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        What the bill charges stays the same; only when it is due changes. This is possible while nothing has been paid on it.
      </p>
      <SelectInput label="Payment" value={planId} onChange={(e) => setPlanId(e.target.value)}>
        <option value="">In full, by one date</option>
        {plans.data?.data.map((p) => (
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
        min={today()}
        value={first}
        onChange={(e) => setFirst(e.target.value)}
      />
      <ErrorNotice error={save.error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" busy={save.isPending}>
          Save the schedule
        </Button>
      </div>
    </form>
  );
}

// ── Refunds, credits and write-offs, reversals ──────────────────────────────

function PaymentState({ payment: p }: { payment: Payment }) {
  if (p.status === 'REVERSED') return <Badge status="REVERSED">Reversed</Badge>;
  if (p.status === 'REFUNDED') return <Badge status="REVOKED">Refunded</Badge>;
  if (p.status === 'PARTIALLY_REFUNDED') return <Badge status="PENDING">Part refunded</Badge>;
  return null;
}

function Corrections({ account: a }: { account: Schemas['AccountOut'] }) {
  return (
    <div className="mt-6">
      <Card title="Refunds and adjustments">
        <ul className="divide-y divide-slate-100 text-sm">
          {a.refunds.map((r) => (
            <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
              <div>
                <p className="font-medium text-slate-900">
                  Refund {formatMoney(r.amountMinor, r.currency)}{' '}
                  <span className="font-normal text-slate-600">· from {r.receiptNumber} · {methodName(r.method).toLowerCase()}</span>
                </p>
                <p className="text-xs text-slate-600">
                  {r.refundNumber} · {r.reason} · asked by {r.requestedByName}
                  {r.approvedByName ? `, approved by ${r.approvedByName}` : ''}
                  {r.rejectionReason ? `, turned down: ${r.rejectionReason}` : ''}
                  {r.failureReason ? ` · failed: ${r.failureReason}` : ''}
                </p>
              </div>
              <DecisionBadge status={r.status} />
            </li>
          ))}
          {a.adjustments.map((x) => (
            <li key={x.id} className="flex flex-wrap items-start justify-between gap-3 py-2.5">
              <div>
                <p className="font-medium text-slate-900">
                  {adjustmentName(x.adjustmentType)} {formatMoney(x.amountMinor, x.currency)}
                  {x.invoiceNumber && <span className="font-normal text-slate-600"> · on {x.invoiceNumber}</span>}
                </p>
                <p className="text-xs text-slate-600">
                  {x.adjustmentNumber} · {x.reason} · asked by {x.requestedByName}
                  {x.approvedByName ? `, approved by ${x.approvedByName}` : ''}
                  {x.rejectionReason ? `, turned down: ${x.rejectionReason}` : ''}
                </p>
              </div>
              <DecisionBadge status={x.status} />
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function AskRefund({
  payment,
  most,
  onDone,
  onCancel,
}: {
  payment: Payment;
  most: number;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(moneyInput(Math.min(most, payment.unallocatedMinor > 0 ? payment.unallocatedMinor : most)));
  const [method, setMethod] = useState<Schemas['RequestRefund']['method']>('CASH');
  const [reason, setReason] = useState('');
  const amountMinor = parseMoney(amount);
  const ask = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/refunds', {
          body: { paymentId: payment.id, amountMinor: amountMinor ?? 0, method, reason: reason.trim() },
        }),
      ),
    onSuccess: (refund) => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', payment.studentId] });
      void queryClient.invalidateQueries({ queryKey: ['refunds'] });
      onDone(`Refund ${refund.refundNumber} is waiting for somebody else to approve it and pay it out.`);
    },
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        ask.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        Up to {formatMoney(most, payment.currency)} of this payment can be handed back
        {payment.unallocatedMinor > 0 ? `; ${formatMoney(payment.unallocatedMinor, payment.currency)} of it is unused credit` : ''}.
        Money that paid a bill reopens that bill. Somebody else approves the refund
        {payment.source === 'GATEWAY'
          ? ', and it goes back through the payment service to the card or mobile money it came from.'
          : ' and pays it out.'}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput
          label="Amount (GH₵)"
          required
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={amountMinor === null ? 'Give an amount like 500' : amountMinor > most ? `At most ${formatMoney(most)}` : undefined}
        />
        {payment.source !== 'GATEWAY' && (
          <SelectInput label="Paid back by" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}>
            {METHODS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </SelectInput>
        )}
      </div>
      <TextArea label="Why" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      <ErrorNotice error={ask.error} shownFields={['reason']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          busy={ask.isPending}
          disabled={amountMinor === null || amountMinor > most || reason.trim().length < 3}
        >
          Ask for approval
        </Button>
      </div>
    </form>
  );
}

function Reverse({ payment, onDone }: { payment: Payment; onDone: (message: string) => void }) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState(payment.method === 'CHEQUE' ? 'The cheque bounced' : '');
  const [confirmFirst, setConfirmFirst] = useState(false);
  const reverse = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/payments/{payment_id}/reverse', {
          params: { path: { payment_id: payment.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', payment.studentId] });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      onDone(`Payment ${payment.receiptNumber} is reversed. What it paid for is owed again.`);
    },
    onError: (error) => setConfirmFirst(needsStepUp(error)),
  });
  if (confirmFirst) {
    return (
      <StepUpPrompt
        reason="Reversing a payment puts money back on what a pupil owes, so it checks it is really you."
        onConfirmed={() => {
          setConfirmFirst(false);
          reverse.mutate();
        }}
      />
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        reverse.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        For money that never arrived: a bounced cheque, a slip that was never paid in. The payment stays on record,
        marked reversed, and the {formatMoney(payment.amountMinor, payment.currency)} it paid is owed again.
      </p>
      <TextArea label="Why" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
      <ErrorNotice error={needsStepUp(reverse.error) ? null : reverse.error} shownFields={['reason']} />
      <div className="flex justify-end">
        <Button type="submit" variant="danger" busy={reverse.isPending} disabled={reason.trim().length < 3}>
          Reverse the payment
        </Button>
      </div>
    </form>
  );
}

function AskAdjustment({
  account: a,
  onDone,
  onCancel,
}: {
  account: Schemas['AccountOut'];
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const unpaid = a.invoices.filter((i) => i.status === 'ISSUED' || i.status === 'PARTIALLY_PAID');
  const [type, setType] = useState<'CREDIT' | 'WRITE_OFF'>('CREDIT');
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const bill = unpaid.find((i) => i.id === invoiceId);
  const amountMinor = parseMoney(amount);
  const tooMuch = bill !== undefined && amountMinor !== null && amountMinor > bill.balanceMinor;
  const ask = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/account-adjustments', {
          body: {
            studentId: a.studentId,
            adjustmentType: type,
            amountMinor: amountMinor ?? 0,
            invoiceId: invoiceId || null,
            reason: reason.trim(),
          },
        }),
      ),
    onSuccess: (made) => {
      void queryClient.invalidateQueries({ queryKey: ['fee-account', a.studentId] });
      void queryClient.invalidateQueries({ queryKey: ['account-adjustments'] });
      onDone(`${adjustmentName(made.adjustmentType)} ${made.adjustmentNumber} is waiting for somebody else to approve it.`);
    },
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        ask.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        Takes money off what is owed, without any being received: a credit for a correction or goodwill, a write-off for a
        debt the school will not collect. Somebody else approves it. To charge more, put it on a bill.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectInput label="Kind" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          <option value="CREDIT">Credit</option>
          <option value="WRITE_OFF">Write-off</option>
        </SelectInput>
        <SelectInput label="Bill" value={invoiceId} onChange={(e) => setInvoiceId(e.target.value)} required={type === 'WRITE_OFF'}>
          <option value="">{type === 'WRITE_OFF' ? 'Choose the bill…' : 'The oldest unpaid bill'}</option>
          {unpaid.map((i) => (
            <option key={i.id} value={i.id}>
              {i.invoiceNumber} · {formatMoney(i.balanceMinor, i.currency)} to pay
            </option>
          ))}
        </SelectInput>
        <TextInput
          label="Amount (GH₵)"
          required
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          error={
            amount && amountMinor === null
              ? 'Give an amount like 500'
              : tooMuch
                ? `At most ${formatMoney(bill!.balanceMinor)} is owed on that bill`
                : undefined
          }
        />
      </div>
      <TextArea label="Why" required rows={2} value={reason} onChange={(e) => setReason(e.target.value)} hint="The approver reads this." />
      <ErrorNotice error={ask.error} shownFields={['reason']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          busy={ask.isPending}
          disabled={amountMinor === null || tooMuch || reason.trim().length < 3 || (type === 'WRITE_OFF' && !invoiceId)}
        >
          Ask for approval
        </Button>
      </div>
    </form>
  );
}

// ── Discounts ───────────────────────────────────────────────────────────────

function PupilDiscounts({ studentId, studentName }: { studentId: string; studentName: string }) {
  const awards = useAwards({ studentId });
  const [giving, setGiving] = useState(false);
  const [ending, setEnding] = useState<Schemas['AwardOut'] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="mt-6">
      <Card
        title="Discounts and scholarships"
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              setNotice(null);
              setGiving(true);
            }}
          >
            Give a discount
          </Button>
        }
      >
        {notice && (
          <p className="mb-3 text-sm font-medium text-emerald-800" role="status">
            {notice}
          </p>
        )}
        {awards.isPending && <Loading />}
        <ErrorNotice error={awards.error} onRetry={() => awards.refetch()} />
        {awards.data && awards.data.data.length === 0 && (
          <p className="text-sm text-slate-600">None. A discount given here waits for a second person to approve it.</p>
        )}
        {awards.data && awards.data.data.length > 0 && <AwardsTable awards={awards.data.data} onEnd={setEnding} />}
      </Card>
      <Dialog open={giving} title={`A discount for ${studentName}`} onClose={() => setGiving(false)} wide>
        {giving && (
          <GiveDiscount
            studentId={studentId}
            onDone={(message) => {
              setGiving(false);
              setNotice(message);
            }}
            onCancel={() => setGiving(false)}
          />
        )}
      </Dialog>
      <Dialog open={ending !== null} title={`End ${ending?.schemeName ?? 'this award'}?`} onClose={() => setEnding(null)}>
        {ending && (
          <EndAward
            award={ending}
            onDone={(message) => {
              setEnding(null);
              setNotice(message);
            }}
            onCancel={() => setEnding(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

function GiveDiscount({
  studentId,
  onDone,
  onCancel,
}: {
  studentId: string;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const queryClient = useQueryClient();
  const schemes = useSchemes();
  const periods = useAllPeriods();
  const years = useYears();
  const [form, setForm] = useState({ schemeId: '', fromId: '', toId: '', own: '', reason: '' });
  const scheme = schemes.data?.data.find((s) => s.id === form.schemeId);
  const percent = scheme?.calcMethod !== 'FIXED';
  const ownBp = form.own.trim() && percent ? parsePercent(form.own) : null;
  const ownAmount = form.own.trim() && !percent ? parseMoney(form.own) : null;
  const ownOk = !form.own.trim() || (percent ? ownBp !== null : ownAmount !== null);
  const yearName = (id: string) => years.data?.data.find((y) => y.id === id)?.name ?? '';
  const terms = [...(periods.data?.data ?? [])].sort((x, y) => x.startDate.localeCompare(y.startDate));
  const label = (p: (typeof terms)[number]) => `${p.name}, ${yearName(p.academicYearId)}`;
  const give = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/student-discount-awards', {
          body: {
            studentId,
            discountSchemeId: form.schemeId,
            validFromPeriodId: form.fromId,
            validToPeriodId: form.toId || null,
            overridePercentBp: ownBp,
            overrideAmountMinor: ownAmount,
            reason: form.reason.trim(),
          },
        }),
      ),
    onSuccess: (award) => {
      void queryClient.invalidateQueries({ queryKey: ['discount-awards'] });
      onDone(`${award.schemeName} is waiting for somebody else to approve it.`);
    },
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value, ...(key === 'schemeId' ? { own: '' } : {}) }));

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        give.mutate();
      }}
    >
      <p className="text-sm text-slate-600">
        Somebody else approves it before it counts. Once approved, it goes on every bill prepared for the terms it covers.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectInput label="Scheme" required value={form.schemeId} onChange={set('schemeId')}>
          <option value="">Choose…</option>
          {schemes.data?.data.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({worthText(s)})
            </option>
          ))}
        </SelectInput>
        <TextInput
          label={percent ? 'Own percentage for this pupil (optional)' : 'Own amount for this pupil, GH₵ (optional)'}
          inputMode="decimal"
          value={form.own}
          onChange={set('own')}
          disabled={!scheme}
          error={ownOk ? undefined : percent ? 'Give a percentage like 25' : 'Give an amount like 300'}
        />
        <SelectInput label="From" required value={form.fromId} onChange={set('fromId')}>
          <option value="">Choose a term…</option>
          {terms.map((p) => (
            <option key={p.id} value={p.id}>
              {label(p)}
            </option>
          ))}
        </SelectInput>
        <SelectInput label="Until" value={form.toId} onChange={set('toId')}>
          <option value="">Until it is ended</option>
          {terms.map((p) => (
            <option key={p.id} value={p.id}>
              {label(p)}
            </option>
          ))}
        </SelectInput>
      </div>
      <TextArea label="Why" required rows={2} value={form.reason} onChange={set('reason')} hint="The approver reads this." />
      <ErrorNotice error={give.error} shownFields={['reason']} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          busy={give.isPending}
          disabled={!form.schemeId || !form.fromId || form.reason.trim().length < 3 || !ownOk}
        >
          Ask for approval
        </Button>
      </div>
    </form>
  );
}

// ── A receipt ───────────────────────────────────────────────────────────────

export function ReceiptPage() {
  const { studentId = '', paymentId = '' } = useParams();
  const account = useAccount(studentId);
  const payment = account.data?.payments.find((p) => p.id === paymentId);

  return (
    <>
      <div className="no-print mb-4 flex items-center justify-between">
        <Link to={`/fees/pupils/${studentId}`} className="text-sm font-semibold text-brand-700">
          ← {account.data?.studentName ?? 'Account'}
        </Link>
        {payment && (
          <Button variant="secondary" onClick={() => window.print()}>
            Print
          </Button>
        )}
      </div>
      {account.isPending && <Loading />}
      <ErrorNotice error={account.error} onRetry={() => account.refetch()} />
      {account.data && !payment && <EmptyState title="That receipt could not be found" />}
      {account.data && payment && <Receipt payment={payment} />}
    </>
  );
}

function Receipt({ payment: p }: { payment: Schemas['PaymentOut'] }) {
  const rows: [string, string][] = [
    ['Pupil', `${p.studentName} (${p.admissionNumber})`],
    ['Paid in by', p.payerName],
    ['Paid', `${methodName(p.method)}${p.channelDetail ? `, ${p.channelDetail}` : ''}`],
    ...(p.offlineReference ? ([['Reference', p.offlineReference]] as [string, string][]) : []),
    ['On', formatDateTime(p.paidAt)],
    ['Paid towards', appliedTo(p.allocations, p.unallocatedMinor, p.currency)],
    ['Balance after this payment', balanceText(p.balanceAfterMinor, p.currency)],
    ['Received by', p.source === 'GATEWAY' ? 'Paid online, through the payment service' : (p.recordedByName ?? '—')],
  ];
  return (
    <section
      aria-label={`Receipt ${p.receiptNumber}`}
      className="mx-auto max-w-xl rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200 print:shadow-none print:ring-0"
    >
      <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <p className="text-sm font-semibold text-slate-600">{APP_NAME}</p>
          <h1 className="text-xl font-semibold text-slate-900">Receipt</h1>
        </div>
        <p className="font-mono text-sm text-slate-700">{p.receiptNumber}</p>
      </div>
      <p className="my-5 text-3xl font-semibold tabular-nums text-slate-900">{formatMoney(p.amountMinor, p.currency)}</p>
      {p.status === 'REVERSED' && (
        <p role="status" className="mb-4 rounded-md bg-red-50 p-3 text-sm font-semibold text-red-800">
          Reversed: {p.reversalReason}. This payment pays for nothing.
        </p>
      )}
      {p.refundedMinor > 0 && (
        <p role="status" className="mb-4 rounded-md bg-amber-50 p-3 text-sm font-medium text-amber-900">
          {formatMoney(p.refundedMinor, p.currency)} of this payment has been handed back.
        </p>
      )}
      <dl className="space-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="grid grid-cols-[10rem_1fr] gap-3">
            <dt className="text-slate-500">{label}</dt>
            <dd className="text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
