/**
 * Fees for the people who pay them: a parent for their child, a pupil for
 * themselves. Each through its own route, by reference (decision E1): the
 * page never sees an internal id.
 *
 * It says what is owed, what each bill is for and what has been received; a
 * parent the school has set up to pay (decision E4) can pay online from here.
 */

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, call, type Schemas } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Dialog } from '../../components/Dialog';
import { Button, Card, EmptyState, ErrorNotice, Loading, PageHeader } from '../../components/ui';
import { formatDate, formatDateTime } from '../../lib/format';
import { balanceText, formatMoney } from '../../lib/money';
import { PayOnline } from './PayOnlinePages';
import { appliedTo, BillLines, BillStatus, BillTotals, Instalments, methodName } from './shared';

export function ChildFeesPage() {
  const { childRef = '' } = useParams();
  const fees = useQuery({
    queryKey: ['me', 'children', childRef, 'fees'],
    queryFn: () =>
      call(() => api.GET('/api/v1/me/children/{student_ref}/fees', { params: { path: { student_ref: childRef } } })),
    retry: false,
  });
  const children = useQuery({ queryKey: ['me', 'children'], queryFn: () => call(() => api.GET('/api/v1/me/children')) });
  const canPay = children.data?.data.find((c) => c.ref === childRef)?.canPayOnline ?? false;
  return (
    <FeesScreen query={fees} back={`/children/${childRef}`} backLabel="Report cards" payAs={canPay ? childRef : undefined} />
  );
}

export function MyFeesPage() {
  const fees = useQuery({ queryKey: ['me', 'fees'], queryFn: () => call(() => api.GET('/api/v1/me/fees')) });
  return <FeesScreen query={fees} />;
}

function FeesScreen({
  query,
  back,
  backLabel,
  payAs,
}: {
  query: { isPending: boolean; error: unknown; data?: Schemas['FeesForFamilyOut']; refetch: () => unknown };
  back?: string;
  backLabel?: string;
  /** The child's reference, when this parent may pay online for them. */
  payAs?: string;
}) {
  const [paying, setPaying] = useState(false);
  if (query.isPending) return <Loading />;
  if (query.error instanceof ApiError && query.error.status === 404) {
    return (
      <EmptyState title="That pupil could not be found">
        <Link to="/" className="font-semibold text-brand-700 underline">
          Back to home
        </Link>
      </EmptyState>
    );
  }
  if (query.error) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />;
  const f = query.data!;
  const open = f.invoices.filter((i) => i.status !== 'VOID');

  return (
    <>
      <PageHeader
        title={`Fees · ${f.studentName}`}
        actions={
          <>
            {back && (
              <Link to={back} className="px-2 py-2 text-sm font-semibold text-brand-700">
                {backLabel}
              </Link>
            )}
            {payAs && f.balanceMinor > 0 && <Button onClick={() => setPaying(true)}>Pay online</Button>}
          </>
        }
      />
      {payAs && (
        <Dialog open={paying} title={`Pay ${f.studentName}’s fees`} onClose={() => setPaying(false)}>
          {paying && (
            <PayOnline childRef={payAs} owed={f.balanceMinor} currency={f.currency} onCancel={() => setPaying(false)} />
          )}
        </Dialog>
      )}
      <div className="mb-6 rounded-lg bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <p className="text-2xl font-semibold text-slate-900">{balanceText(f.balanceMinor, f.currency)}</p>
        {f.overdueMinor > 0 && (
          <p className="mt-1 text-sm font-medium text-red-700">
            {formatMoney(f.overdueMinor, f.currency)} of it is past its due date.
          </p>
        )}
        <p className="mt-2 text-sm text-slate-600">
          Pay at the school office or into the school’s account, quoting the bill number. Each payment is receipted
          here.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Bills">
          {open.length === 0 && <EmptyState title="No bills yet">Bills appear here once the school issues them.</EmptyState>}
          <div className="space-y-5">
            {open.map((i) => (
              <article key={i.ref} aria-label={`Bill ${i.invoiceNumber}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">
                      {i.periodName ?? 'Bill'} <span className="font-mono text-xs text-slate-500">{i.invoiceNumber}</span>
                    </p>
                    <p className="text-xs text-slate-600">
                      Issued {formatDate(i.issueDate)} · pay by {formatDate(i.dueDate)}
                    </p>
                  </div>
                  <BillStatus status={i.status} overdue={i.overdue} />
                </div>
                <div className="mt-2">
                  <BillLines lines={i.lines} currency={i.currency} />
                  <BillTotals bill={i} />
                  <Instalments instalments={i.instalments} currency={i.currency} />
                </div>
              </article>
            ))}
          </div>
        </Card>

        <Card title="Payments received">
          {f.payments.length === 0 && <EmptyState title="No payments yet" />}
          <ul className="divide-y divide-slate-100">
            {f.payments.map((p) => (
              <li key={p.receiptNumber} className="py-3">
                <p className="flex justify-between gap-3 font-medium text-slate-900">
                  <span className={p.status === 'REVERSED' ? 'line-through' : ''}>{formatMoney(p.amountMinor, p.currency)}</span>
                  <span className="font-mono text-xs font-normal text-slate-500">{p.receiptNumber}</span>
                </p>
                {p.status === 'REVERSED' && (
                  <p className="text-xs font-medium text-red-700">Reversed: the money did not reach the school.</p>
                )}
                {p.refundedMinor > 0 && (
                  <p className="text-xs text-slate-600">{formatMoney(p.refundedMinor, p.currency)} of it was handed back.</p>
                )}
                <p className="text-xs text-slate-600">
                  {formatDateTime(p.paidAt)} · {methodName(p.method)} · from {p.payerName}
                </p>
                <p className="text-xs text-slate-500">
                  Paid{' '}
                  {appliedTo(
                    p.allocations,
                    p.amountMinor - p.allocations.reduce((sum, a) => sum + a.amountMinor, 0),
                    p.currency,
                  )}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
