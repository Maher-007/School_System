/**
 * How values are written on screen. One place, so a date or a position reads
 * the same on every page.
 */

// Spelled out rather than taken from Intl: browsers' locale data disagrees
// ("Sep" in one, "Sept" in another), and a date should read the same on
// every computer in the school.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parse(value: string): Date {
  // A date-only value is read at midday, so no timezone can move it a day.
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
}

/** "2026-09-15" → "15 Sep 2026". */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = parse(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

/** "15 Sep 2026, 14:05", in the reader's own time. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = parse(value);
  if (Number.isNaN(date.getTime())) return value;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${formatDate(value)}, ${hh}:${mm}`;
}

/** "08:00:00" → "08:00". */
export function formatTime(value: string | null | undefined): string {
  return value ? value.slice(0, 5) : '—';
}

/** 1 → "1st", 2 → "2nd", 11 → "11th", 22 → "22nd". */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

/**
 * A position as a report card prints it. Ties share a position and say so:
 * two pupils on 84 are "2nd equal", not 2nd and 3rd by row order.
 */
export function position(value: number | null | undefined, tied = false): string {
  if (value === null || value === undefined) return '—';
  return tied ? `${ordinal(value)} equal` : ordinal(value);
}

/** A score, with only as many decimals as it has. */
export function score(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');
}

/** What a level calls its periods: JHS and SHS run terms, the University semesters. */
export function periodLabel(periodType: string | null | undefined, plural = false): string {
  const word = periodType === 'SEMESTER' ? 'Semester' : 'Term';
  return plural ? `${word}s` : word;
}

/** "IN_PROGRESS" → "In progress". */
export function humanise(value: string | null | undefined): string {
  if (!value) return '—';
  const words = value.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`;
}
