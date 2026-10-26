/**
 * Money on screen. The API counts in pesewas (whole numbers, never floats);
 * these turn that into "GH₵ 1,500.00" and back.
 *
 * Written out by hand rather than with Intl, for the reason dates are: a
 * receipt should read the same on every computer in the school.
 */

const SYMBOLS: Record<string, string> = { GHS: 'GH₵' };

/** 150000 → "GH₵ 1,500.00". Negative amounts keep their sign. */
export function formatMoney(minor: number, currency = 'GHS'): string {
  const sign = minor < 0 ? '−' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = (abs % 100).toString().padStart(2, '0');
  return `${sign}${SYMBOLS[currency] ?? currency} ${whole}.${cents}`;
}

/** A balance as a person says it: owing, in credit, or settled. */
export function balanceText(minor: number, currency = 'GHS'): string {
  if (minor > 0) return `${formatMoney(minor, currency)} owing`;
  if (minor < 0) return `${formatMoney(-minor, currency)} in credit`;
  return 'Nothing owing';
}

/**
 * What someone typed, in pesewas: "1,500", "1500.5" and "1 500.50" all work.
 * Null for anything that is not a positive amount with at most two decimals,
 * so a slip of the finger is refused, not rounded.
 */
export function parseMoney(text: string): number | null {
  const cleaned = text.trim().replace(/^GH₵\s*/i, '').replace(/[,\s]/g, '');
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

/** Pesewas back into what a person would type: 150050 → "1500.50". */
export function moneyInput(minor: number): string {
  return `${Math.floor(minor / 100)}.${(minor % 100).toString().padStart(2, '0')}`;
}
