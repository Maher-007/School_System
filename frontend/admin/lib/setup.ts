/**
 * The rules the setup forms check as you type. The API checks all of them
 * again and has the final word; these only save a round trip and say what
 * is wrong before anything is sent.
 */

import type { Schemas } from '../../src/api/client';

// ── Marking schemes ─────────────────────────────────────────────────────────

export interface ComponentRow {
  code: string;
  name: string;
  group: 'CONTINUOUS_ASSESSMENT' | 'EXAMINATION';
  weight: string;
  outOf: string;
  required: boolean;
}

/** A common starting point, nothing more: every number is editable. */
export const STARTER_COMPONENTS: ComponentRow[] = [
  { code: 'CA', name: 'Class score', group: 'CONTINUOUS_ASSESSMENT', weight: '30', outOf: '30', required: true },
  { code: 'EXAM', name: 'End-of-term exam', group: 'EXAMINATION', weight: '70', outOf: '100', required: true },
];

/** The weights as typed, added up to two decimal places. Blanks count as 0. */
export function weightTotal(rows: Pick<ComponentRow, 'weight'>[]): number {
  const cents = rows.reduce((sum, row) => {
    const value = Number(row.weight);
    return sum + (Number.isFinite(value) ? Math.round(value * 100) : 0);
  }, 0);
  return cents / 100;
}

/** The schemes a subject may use: active, and not tied to another level or subject. */
export function schemesFor(
  subject: { levelId: string; courseId: string },
  schemes: Schemas['SchemeOut'][],
): Schemas['SchemeOut'][] {
  return schemes
    .filter(
      (s) =>
        s.status === 'ACTIVE' &&
        (s.levelId === null || s.levelId === subject.levelId) &&
        (s.courseId === null || s.courseId === subject.courseId),
    )
    .sort((a, b) => specificity(b) - specificity(a) || a.name.localeCompare(b.name));
}

/** The most specific first: this subject's own, then the level's, then any. */
function specificity(s: Schemas['SchemeOut']): number {
  return (s.courseId ? 4 : 0) + (s.levelId ? 2 : 0) + (s.isDefault ? 1 : 0);
}

export function scalesFor(
  subject: { levelId: string },
  scales: Schemas['GradingScaleOut'][],
): Schemas['GradingScaleOut'][] {
  return scales.filter((s) => s.status === 'ACTIVE' && (s.levelId === null || s.levelId === subject.levelId));
}

// ── Grading scales ──────────────────────────────────────────────────────────

export interface BandRow {
  minScore: string;
  label: string;
  meaning: string;
  point: string;
  pass: boolean;
}

/** WASSCE-shaped bands, the usual starting point in Ghana. Editable. */
export const STARTER_BANDS: BandRow[] = [
  { minScore: '80', label: 'A1', meaning: 'Excellent', point: '4', pass: true },
  { minScore: '70', label: 'B2', meaning: 'Very good', point: '3.5', pass: true },
  { minScore: '65', label: 'B3', meaning: 'Good', point: '3', pass: true },
  { minScore: '60', label: 'C4', meaning: 'Credit', point: '2.5', pass: true },
  { minScore: '55', label: 'C5', meaning: 'Credit', point: '2', pass: true },
  { minScore: '50', label: 'C6', meaning: 'Credit', point: '1.5', pass: true },
  { minScore: '45', label: 'D7', meaning: 'Pass', point: '1', pass: true },
  { minScore: '40', label: 'E8', meaning: 'Pass', point: '0.5', pass: true },
  { minScore: '0', label: 'F9', meaning: 'Fail', point: '0', pass: false },
];

/** The first thing wrong with a set of bands, worded for the person fixing it. */
export function bandProblem(rows: BandRow[], withPoints: boolean): string | null {
  const scores = rows.map((r) => r.minScore.trim());
  if (scores.some((s) => s === '' || !Number.isFinite(Number(s)))) return 'Every band needs the score it starts at.';
  if (!scores.some((s) => Number(s) === 0)) {
    return 'One band must start at 0, or a pupil scoring below the lowest band gets no grade.';
  }
  if (new Set(scores.map(Number)).size !== scores.length) return 'Two bands start at the same score.';
  const labels = rows.map((r) => r.label.trim());
  if (labels.some((l) => l === '')) return 'Every band needs a grade.';
  if (new Set(labels).size !== labels.length) return 'Two bands have the same grade.';
  if (withPoints && rows.some((r) => r.point.trim() === '')) return 'Every band needs its grade point.';
  return null;
}

export function bandsFrom(scale: Schemas['GradingScaleOut']): BandRow[] {
  return scale.bands.map((b) => ({
    minScore: String(b.minScore),
    label: b.gradeLabel,
    meaning: b.interpretation ?? '',
    point: b.gradePoint === null || b.gradePoint === undefined ? '' : String(b.gradePoint),
    pass: b.isPass,
  }));
}

// ── Year groups ─────────────────────────────────────────────────────────────

/** The next year a level does not have yet: 1, then 2, and so on. */
export function nextOrdinal(groups: Schemas['YearGroupOut'][], levelId: string): number {
  const taken = groups.filter((g) => g.levelId === levelId).map((g) => g.ordinal);
  return taken.length ? Math.max(...taken) + 1 : 1;
}

/** "" becomes null, anything else a number: for optional numeric fields. */
export function optionalNumber(value: string): number | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : Number(trimmed);
}
