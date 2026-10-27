/**
 * Paying online, for a parent the school has set up to pay (decision E4).
 *
 * The card number or the mobile money approval never touches this app: the
 * parent is sent to the payment service's own page, and comes back to the
 * result page here. That page believes nothing the browser brings back. It
 * asks the school's server, which asks the payment service, until the
 * answer is in; with mobile money that can take a minute or two while the
 * parent approves on their phone.
 */

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, call } from '../../api/client';
import { ApiError } from '../../api/errors';
import { Button, EmptyState, ErrorNotice, Loading, PageHeader, SelectInput, SuccessNotice, TextInput } from '../../components/ui';
import { formatMoney, moneyInput, parseMoney } from '../../lib/money';

/** Leaving for the payment service. One place, so tests can watch it happen. */
export const leave = {
  to(url: string) {
    window.location.assign(url);
  },
};

const CHANNELS = [
  ['MOBILE_MONEY', 'Mobile money (MTN, Telecel, AT)'],
  ['CARD', 'Card (Visa, Mastercard)'],
  ['ANY', 'Choose on the next page'],
] as const;

export function PayOnline({
  childRef,
  owed,
  currency,
  onCancel,
}: {
  childRef: string;
  owed: number;
  currency: string;
  onCancel: () => void;
}) {
  const [amount, setAmount] = useState(moneyInput(owed));
  const [channel, setChannel] = useState<(typeof CHANNELS)[number][0]>('MOBILE_MONEY');
  // One key for this payment: pressing Pay twice opens one checkout, not two.
  const [key] = useState(() => crypto.randomUUID());
  const amountMinor = parseMoney(amount);
  const pay = useMutation({
    mutationFn: () =>
      call(() =>
        api.POST('/api/v1/payments/initiate', {
          params: { header: { 'Idempotency-Key': key } },
          body: { studentRef: childRef, amountMinor: amountMinor ?? 0, channel },
        }),
      ),
    onSuccess: (opened) => leave.to(opened.authorizationUrl),
  });
  const needsTwoFactor = pay.error instanceof ApiError && pay.error.code === 'MFA_ENROLMENT_REQUIRED';

  return (
    <form
      className="space-y-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        pay.mutate();
      }}
    >
      <p className="text-sm text-slate-700">
        You will be taken to the payment service’s secure page to pay. Your card or mobile money details go to them, never
        to the school. You come back here when it is done.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextInput
          label="Amount (GH₵)"
          required
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          hint={`${formatMoney(owed, currency)} is owed.`}
          error={
            amountMinor === null ? 'Give an amount like 500' : amountMinor > owed ? `At most ${formatMoney(owed, currency)}` : undefined
          }
        />
        <SelectInput label="Pay by" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
          {CHANNELS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectInput>
      </div>
      {needsTwoFactor ? (
        <div role="alert" className="rounded-md bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
          Paying online needs two-factor sign-in on your account, so nobody else can pay from it.{' '}
          <Link to="/security" className="font-semibold underline">
            Set it up on the Security page
          </Link>
          , then come back.
        </div>
      ) : (
        <ErrorNotice error={pay.error} />
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" busy={pay.isPending || pay.isSuccess} disabled={amountMinor === null || amountMinor > owed}>
          Pay {amountMinor ? formatMoney(amountMinor, currency) : ''}
        </Button>
      </div>
    </form>
  );
}

const SETTLED = ['SUCCEEDED', 'FAILED', 'ABANDONED', 'CANCELLED', 'AMOUNT_MISMATCH', 'REVERSED', 'REFUNDED', 'PARTIALLY_REFUNDED'];

export function PaymentResultPage() {
  const [params] = useSearchParams();
  const reference = params.get('reference') ?? '';
  const [startedAt] = useState(() => Date.now());
  const status = useQuery({
    queryKey: ['payment', reference],
    queryFn: () =>
      call(() => api.GET('/api/v1/payments/transactions/{reference}', { params: { path: { reference } } })),
    enabled: reference.length >= 4,
    retry: false,
    // Ask again every few seconds until the payment service has answered,
    // for up to ten minutes (a mobile money approval can take a while).
    refetchInterval: (query) =>
      !query.state.data || SETTLED.includes(query.state.data.status) || Date.now() - startedAt > 10 * 60_000 ? false : 3000,
  });
  const t = status.data;
  const back = t?.studentRef ? `/children/${t.studentRef}/fees` : '/';

  return (
    <>
      <PageHeader title="Your payment" />
      {!reference && <EmptyState title="There is no payment to show here" />}
      {reference && status.isPending && <Loading label="Checking with the payment service…" />}
      {status.error instanceof ApiError && status.error.status === 404 ? (
        <EmptyState title="That payment could not be found">
          <Link to="/" className="font-semibold text-brand-700 underline">
            Back to home
          </Link>
        </EmptyState>
      ) : (
        <ErrorNotice error={status.error} onRetry={() => status.refetch()} />
      )}
      {t && (
        <div className="max-w-xl space-y-4">
          {t.status === 'SUCCEEDED' && (
            <SuccessNotice>
              Paid: {formatMoney(t.amountMinor, t.currency)} for {t.studentName}. Receipt {t.receiptNumber}.
            </SuccessNotice>
          )}
          {(t.status === 'INITIATED' || t.status === 'PENDING') && (
            <div role="status" className="rounded-md bg-sky-50 p-4 text-sm text-sky-900 ring-1 ring-inset ring-sky-200">
              <p className="font-semibold">Waiting for the payment service to confirm…</p>
              <p className="mt-1">
                If you are paying by mobile money, approve the payment on your phone. This page updates by itself.
              </p>
            </div>
          )}
          {(t.status === 'FAILED' || t.status === 'ABANDONED' || t.status === 'CANCELLED') && (
            <div role="alert" className="rounded-md bg-red-50 p-4 text-sm text-red-800 ring-1 ring-inset ring-red-200">
              <p className="font-semibold">The payment did not go through.</p>
              <p className="mt-1">Nothing was taken. You can try again from the fees page.</p>
            </div>
          )}
          {t.status === 'AMOUNT_MISMATCH' && (
            <div role="alert" className="rounded-md bg-amber-50 p-4 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">
              <p className="font-semibold">The school is checking this payment.</p>
              <p className="mt-1">
                The amount the payment service reported is not the one expected, so a person at the school will look at it
                before it counts. Keep your reference: {t.reference}.
              </p>
            </div>
          )}
          <p className="text-xs text-slate-500">Reference {t.reference}</p>
          <Link to={back} className="inline-block text-sm font-semibold text-brand-700">
            Back to the fees
          </Link>
        </div>
      )}
    </>
  );
}
