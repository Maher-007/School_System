/**
 * What the bursar and the head read: how much a term's bills came to and how
 * much is in, who owes and for how long, and whether the books still add up.
 *
 * The check recomputes every account from its entries and every entry's
 * fingerprint from the one before. It should always come back clean; if it
 * does not, something changed the books outside the app, and the problems
 * say where.
 */

import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, call } from '../../../src/api/client';
import { Button, Card, EmptyState, ErrorNotice, Loading, PageHeader, SuccessNotice, Table, td, th } from '../../../src/components/ui';
import { formatMoney } from '../../../src/lib/money';
import { TermFields, useTermChoice } from '../../../src/pages/fees/shared';

export function FinanceReportsPage() {
  const choice = useTermChoice();
  const collections = useQuery({
    queryKey: ['finance', 'collections', choice.periodId],
    queryFn: () =>
      call(() => api.GET('/api/v1/finance/collections', { params: { query: { academicPeriodId: choice.periodId } } })),
    enabled: Boolean(choice.periodId),
  });
  const defaulters = useQuery({
    queryKey: ['finance', 'defaulters'],
    queryFn: () => call(() => api.GET('/api/v1/finance/defaulters')),
  });
  const check = useMutation({ mutationFn: () => call(() => api.GET('/api/v1/finance/reconciliation')) });
  const c = collections.data;
  const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—');

  return (
    <>
      <Link to="/fees" className="mb-4 inline-block text-sm font-semibold text-brand-700">
        ← Fees
      </Link>
      <PageHeader
        title="Fees reports"
        description="Collections by class, who owes and for how long, and a check of the books. Collected is money received; credits and write-offs are counted apart."
      />

      <div className="space-y-6">
        <Card title="Collections">
          <div className="mb-4 grid gap-3 sm:grid-cols-4">
            <TermFields choice={choice} />
          </div>
          {(choice.loading || collections.isFetching) && <Loading />}
          <ErrorNotice error={choice.error ?? collections.error} onRetry={() => collections.refetch()} />
          {c && c.rows.length === 0 && <EmptyState title="Nothing billed this term yet" />}
          {c && c.rows.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Class</th>
                  <th className={`${th} text-right`}>Pupils</th>
                  <th className={`${th} text-right`}>Billed</th>
                  <th className={`${th} text-right`}>Collected</th>
                  <th className={`${th} text-right`}>Credited or written off</th>
                  <th className={`${th} text-right`}>Outstanding</th>
                  <th className={`${th} text-right`}>Collected %</th>
                </tr>
              }
            >
              {c.rows.map((r) => (
                <tr key={r.classGroupId ?? 'none'}>
                  <td className={td}>{r.className}</td>
                  <td className={`${td} text-right tabular-nums`}>{r.pupils}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(r.billedMinor, c.currency)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(r.collectedMinor, c.currency)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(r.adjustedMinor, c.currency)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(r.outstandingMinor, c.currency)}</td>
                  <td className={`${td} text-right tabular-nums`}>{share(r.collectedMinor, r.billedMinor)}</td>
                </tr>
              ))}
              <tr className="bg-slate-50 font-semibold">
                <td className={td}>The term</td>
                <td className={`${td} text-right tabular-nums`}>{c.rows.reduce((n, r) => n + r.pupils, 0)}</td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(c.billedMinor, c.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(c.collectedMinor, c.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(c.adjustedMinor, c.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{formatMoney(c.outstandingMinor, c.currency)}</td>
                <td className={`${td} text-right tabular-nums`}>{share(c.collectedMinor, c.billedMinor)}</td>
              </tr>
            </Table>
          )}
        </Card>

        <Card title="Who owes">
          <p className="mb-3 text-sm text-slate-600">
            Every pupil with something to pay, oldest debts first, by how long past its due date.
          </p>
          {defaulters.isPending && <Loading />}
          <ErrorNotice error={defaulters.error} onRetry={() => defaulters.refetch()} />
          {defaulters.data && defaulters.data.data.length === 0 && <EmptyState title="Nobody owes anything" />}
          {defaulters.data && defaulters.data.data.length > 0 && (
            <Table
              head={
                <tr>
                  <th className={th}>Pupil</th>
                  <th className={`${th} text-right`}>Owes</th>
                  <th className={`${th} text-right`}>Up to 30 days</th>
                  <th className={`${th} text-right`}>31–60</th>
                  <th className={`${th} text-right`}>61–90</th>
                  <th className={`${th} text-right`}>Over 90</th>
                </tr>
              }
            >
              {defaulters.data.data.map((d) => (
                <tr key={d.studentId}>
                  <td className={td}>
                    <Link to={`/fees/pupils/${d.studentId}`} className="font-medium text-brand-700 hover:underline">
                      {d.studentName}
                    </Link>
                    <span className="block text-xs text-slate-500">
                      {d.admissionNumber}
                      {d.className ? ` · ${d.className}` : ''}
                    </span>
                  </td>
                  <td className={`${td} text-right font-semibold tabular-nums`}>{formatMoney(d.balanceMinor)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(d.days0To30Minor)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(d.days31To60Minor)}</td>
                  <td className={`${td} text-right tabular-nums`}>{formatMoney(d.days61To90Minor)}</td>
                  <td className={`${td} text-right tabular-nums text-red-700`}>{formatMoney(d.daysOver90Minor)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>

        <OnlinePayments />

        <Card title="Check the books" actions={<Button variant="secondary" busy={check.isPending} onClick={() => check.mutate()}>Run the check</Button>}>
          <p className="text-sm text-slate-600">
            Adds up every account from its entries and confirms no entry has been altered since it was written.
          </p>
          <div className="mt-3">
            <ErrorNotice error={check.error} />
            {check.data && check.data.problems.length === 0 && (
              <SuccessNotice>
                {check.data.accountsChecked} accounts and {check.data.entriesChecked} entries checked. Everything adds up.
              </SuccessNotice>
            )}
            {check.data && check.data.problems.length > 0 && (
              <div role="alert" className="rounded-md bg-red-50 p-4 text-sm text-red-800 ring-1 ring-inset ring-red-200">
                <p className="font-semibold">
                  {check.data.problems.length} {check.data.problems.length === 1 ? 'problem' : 'problems'} in{' '}
                  {check.data.accountsChecked} accounts
                </p>
                <ul className="mt-2 list-disc space-y-0.5 pl-5">
                  {check.data.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      </div>
    </>
  );
}

/**
 * Online payments a person must look at: the payment service reported a
 * different amount from the one expected, so nothing was credited. And a
 * button to ask the payment service about anything still open now, which a
 * scheduled job also does every few minutes.
 */
function OnlinePayments() {
  const parked = useQuery({
    queryKey: ['payment-transactions', 'AMOUNT_MISMATCH'],
    queryFn: () => call(() => api.GET('/api/v1/payment-transactions', { params: { query: { status: 'AMOUNT_MISMATCH' } } })),
  });
  const sweep = useMutation({
    mutationFn: () => call(() => api.POST('/api/v1/finance/payments/sweep')),
    onSuccess: () => void parked.refetch(),
  });
  return (
    <Card
      title="Online payments to check"
      actions={
        <Button variant="secondary" busy={sweep.isPending} onClick={() => sweep.mutate()}>
          Check with the payment service now
        </Button>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        A payment whose amount does not match its bill is never counted automatically. It waits here for a person.
      </p>
      <ErrorNotice error={parked.error ?? sweep.error} />
      {sweep.data && (
        <div className="mb-3">
          <SuccessNotice>
            {sweep.data.checked} open payments checked: {sweep.data.settled} paid, {sweep.data.abandoned} closed unpaid
            {sweep.data.refunds ? `, ${sweep.data.refunds} refunds settled` : ''}.
          </SuccessNotice>
        </div>
      )}
      {parked.isPending && <Loading />}
      {parked.data && parked.data.data.length === 0 && <p className="text-sm text-slate-700">None waiting.</p>}
      {parked.data && parked.data.data.length > 0 && (
        <ul className="divide-y divide-slate-100 text-sm">
          {parked.data.data.map((t) => (
            <li key={t.id} className="py-2.5">
              <p className="font-medium text-slate-900">
                {t.studentName} · {formatMoney(t.amountMinor, t.currency)} expected{' '}
                <span className="font-mono text-xs text-slate-500">{t.reference}</span>
              </p>
              <p className="text-xs text-slate-600">
                Paid by {t.initiatedByName}. {t.failureReason}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
