/**
 * Pieces every fees screen shares: choosing a term, a bill's status, a bill's
 * lines, and the receipt. Staff and families see the same bill drawn the
 * same way; only what surrounds it differs.
 */

import { useState } from 'react';
import type { Schemas } from '../../api/client';
import { Badge, SelectInput } from '../../components/ui';
import { formatDate, humanise } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { defaultYear, useLevels, usePeriods, useYears } from '../../lib/lookups';

type Line = Schemas['InvoiceLineOut'];
type Instalment = Schemas['InstalmentOut'];

// ── Choosing a term ─────────────────────────────────────────────────────────

/** A year, then one of its terms: the current year and its open term to begin with. */
export function useTermChoice() {
  const years = useYears();
  const levels = useLevels();
  const [chosenYear, setYear] = useState('');
  const [chosenPeriod, setPeriod] = useState('');
  const yearId = chosenYear || defaultYear(years.data?.data)?.id || '';
  const periods = usePeriods(yearId);
  const list = periods.data?.data ?? [];
  const fallback = list.find((p) => p.status === 'OPEN') ?? list[0];
  const periodId = list.some((p) => p.id === chosenPeriod) ? chosenPeriod : (fallback?.id ?? '');
  const manyLevels = new Set(list.map((p) => p.levelId)).size > 1;
  const levelName = (id: string) => levels.data?.data.find((l) => l.id === id)?.name ?? '';
  const periodName = (p: (typeof list)[number]) => (manyLevels ? `${p.name} · ${levelName(p.levelId)}` : p.name);

  return {
    years: years.data?.data ?? [],
    periods: list,
    yearId,
    periodId,
    period: list.find((p) => p.id === periodId),
    periodName,
    setYear: (id: string) => {
      setYear(id);
      setPeriod('');
    },
    setPeriod,
    loading: years.isPending || (Boolean(yearId) && periods.isPending),
    error: years.error ?? periods.error,
  };
}

export function TermFields({ choice }: { choice: ReturnType<typeof useTermChoice> }) {
  return (
    <>
      <SelectInput label="Year" value={choice.yearId} onChange={(e) => choice.setYear(e.target.value)}>
        {choice.years.map((y) => (
          <option key={y.id} value={y.id}>
            {y.name}
          </option>
        ))}
      </SelectInput>
      <SelectInput
        label="Term"
        value={choice.periodId}
        onChange={(e) => choice.setPeriod(e.target.value)}
        disabled={choice.periods.length === 0}
      >
        {choice.periods.length === 0 && <option value="">No terms in this year</option>}
        {choice.periods.map((p) => (
          <option key={p.id} value={p.id}>
            {choice.periodName(p)}
          </option>
        ))}
      </SelectInput>
    </>
  );
}

// ── A bill ──────────────────────────────────────────────────────────────────

export function BillStatus({ status, overdue }: { status: string; overdue: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Badge status={status}>{status === 'PARTIALLY_PAID' ? 'Part paid' : humanise(status)}</Badge>
      {overdue && <Badge status="OVERDUE">Overdue</Badge>}
    </span>
  );
}

/**
 * What the bill is for, line by line: the full price, then whatever each
 * discount or scholarship took off it. An optional item shows, marked, but
 * is not charged.
 */
export function BillLines({ lines, currency }: { lines: Line[]; currency: string }) {
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {lines.map((line, i) => (
        <li key={i} className="py-1.5">
          <div className="flex items-baseline justify-between gap-4">
            <span className={line.optedIn ? 'text-slate-800' : 'text-slate-500'}>
              {line.description}
              {!line.optedIn && <span className="ml-2 text-xs">(optional, not charged)</span>}
            </span>
            <span className={`tabular-nums ${line.optedIn ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
              {formatMoney(line.grossAmountMinor, currency)}
            </span>
          </div>
          {line.discounts.map((d, j) => (
            <div key={j} className="flex items-baseline justify-between gap-4 pl-4 text-xs text-emerald-800">
              <span>{d.name}</span>
              <span className="tabular-nums">−{formatMoney(d.amountMinor, currency)}</span>
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

export function BillTotals({
  bill,
}: {
  bill: {
    subtotalMinor: number;
    discountMinor: number;
    totalMinor: number;
    amountPaidMinor: number;
    balanceMinor: number;
    currency: string;
  };
}) {
  return (
    <dl className="mt-2 space-y-1 border-t border-slate-200 pt-2 text-sm">
      {bill.discountMinor > 0 && (
        <>
          <div className="flex justify-between text-slate-700">
            <dt>Before discounts</dt>
            <dd className="tabular-nums">{formatMoney(bill.subtotalMinor, bill.currency)}</dd>
          </div>
          <div className="flex justify-between text-emerald-800">
            <dt>Discounts</dt>
            <dd className="tabular-nums">−{formatMoney(bill.discountMinor, bill.currency)}</dd>
          </div>
        </>
      )}
      <div className="flex justify-between font-semibold">
        <dt>Total</dt>
        <dd className="tabular-nums">{formatMoney(bill.totalMinor, bill.currency)}</dd>
      </div>
      <div className="flex justify-between text-slate-700">
        <dt>Paid</dt>
        <dd className="tabular-nums">{formatMoney(bill.amountPaidMinor, bill.currency)}</dd>
      </div>
      <div className="flex justify-between font-semibold text-slate-900">
        <dt>Still to pay</dt>
        <dd className="tabular-nums">{formatMoney(bill.balanceMinor, bill.currency)}</dd>
      </div>
    </dl>
  );
}

export function Instalments({ instalments, currency }: { instalments: Instalment[]; currency: string }) {
  if (instalments.length <= 1) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-xs text-slate-600">
      {instalments.map((i) => (
        <li key={i.sequence}>
          Part {i.sequence}: {formatMoney(i.amountMinor, currency)} by {formatDate(i.dueDate)} ·{' '}
          {humanise(i.status)}
        </li>
      ))}
    </ul>
  );
}

// ── Payments ────────────────────────────────────────────────────────────────

export const METHODS = [
  ['CASH', 'Cash'],
  ['BANK_TRANSFER', 'Bank deposit or transfer'],
  ['MOBILE_MONEY', 'Mobile money'],
  ['CHEQUE', 'Cheque'],
  ['OTHER', 'Other'],
] as const;

export function methodName(method: string): string {
  return METHODS.find(([value]) => value === method)?.[1] ?? humanise(method);
}

/** Which bills a payment paid, in words. */
export function appliedTo(allocations: Schemas['AllocationOut'][], unallocatedMinor: number, currency: string): string {
  const parts = allocations.map((a) => `${a.invoiceNumber ?? 'a bill'} (${formatMoney(a.amountMinor, currency)})`);
  if (unallocatedMinor > 0) parts.push(`${formatMoney(unallocatedMinor, currency)} kept as credit`);
  return parts.join(', ') || '—';
}

// ── Discounts ───────────────────────────────────────────────────────────────

export const KINDS = [
  ['SCHOLARSHIP', 'Scholarship'],
  ['BURSARY', 'Bursary'],
  ['DISCOUNT', 'Discount'],
  ['SIBLING', 'Sibling discount'],
  ['STAFF_CHILD', 'Staff child'],
  ['WAIVER', 'Waiver'],
] as const;

export function kindName(kind: string): string {
  return KINDS.find(([value]) => value === kind)?.[1] ?? humanise(kind);
}

/** 5000 basis points → "50%"; 1250 → "12.5%". */
export function percentText(bp: number): string {
  return `${(bp / 100).toString()}%`;
}

/** What a scheme or an award takes off, in words. */
export function worthText(value: {
  calcMethod: string;
  percentBp: number | null;
  maxAmountMinor: number | null;
  currency?: string;
} & ({ fixedAmountMinor: number | null } | { amountMinor: number | null })): string {
  if (value.calcMethod === 'PERCENT') {
    const cap = value.maxAmountMinor ? `, at most ${formatMoney(value.maxAmountMinor, value.currency)} a bill` : '';
    return `${percentText(value.percentBp ?? 0)} off${cap}`;
  }
  const amount = 'fixedAmountMinor' in value ? value.fixedAmountMinor : value.amountMinor;
  return `${formatMoney(amount ?? 0, value.currency)} off each bill`;
}
