/**
 * Turning marks into a grade — 01-database-schema.md §13.
 *
 * PURE FUNCTIONS, NO DATABASE. Everything here is arithmetic that a parent may
 * one day ask to have explained line by line, so it is written to be read and
 * tested on its own rather than buried inside a query.
 *
 * The weightings are DATA. Nothing in this file knows that a Ghanaian JHS
 * usually runs 30% class score and 70% exam; it is handed components and does
 * as it is told, which is what lets one deployment serve JHS, SHS and
 * University at once.
 */

export type SpecialCode = 'ABSENT' | 'EXEMPT' | 'INCOMPLETE';

export interface ComponentWeight {
  id: string;
  code: string;
  /** Share of the final total. Across a scheme these sum to exactly 100. */
  weightPercent: number;
  /** What the teacher marks out of — an exam out of 100, class score out of 30. */
  maxRawScore: number;
  isRequired: boolean;
}

export interface MarkValue {
  componentId: string;
  rawScore: number | null;
  specialCode: SpecialCode | null;
}

export interface Band {
  id: string;
  minScore: number;
  gradeLabel: string;
  gradePoint: number | null;
  isPass: boolean;
}

export type TotalOutcome =
  | { kind: 'TOTAL'; total: number }
  /** A required component has no mark yet, so there is no total to report. */
  | { kind: 'INCOMPLETE'; missing: string[] }
  /** Every component was waived. A total of 0 would misrepresent that. */
  | { kind: 'FULLY_EXEMPT' };

/**
 * Rounds half away from zero, which is what a school means by "rounding".
 *
 * NOT `toFixed` and not `Math.round` on the scaled value: both inherit binary
 * floating-point error, and 8.575 rounding down to 8.57 is the kind of thing
 * that is noticed exactly once, by the parent of the pupil it cost a grade.
 * The tolerance absorbs that error without being large enough to promote a
 * score that genuinely sits below the boundary.
 */
export function roundHalfUp(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const fraction = scaled - floor;
  return (fraction >= 0.5 - 1e-9 ? floor + 1 : floor) / factor;
}

/**
 * The weighted total out of 100.
 *
 * The three special codes mean genuinely different things and are treated
 * differently on purpose:
 *
 *   ABSENT     — sat no paper, scores zero. It counts, and it hurts, because
 *                that is what being absent from an exam means.
 *   EXEMPT     — the component does not apply to this pupil. Its weight is
 *                REMOVED and the rest are re-normalised, so a pupil exempt
 *                from a 30% coursework element is marked out of the exam
 *                alone rather than capped at 70.
 *   INCOMPLETE — the mark is outstanding. There is no total yet; reporting one
 *                would mean publishing a number everyone involved knows is
 *                provisional.
 */
export function computeTotal(
  components: ComponentWeight[],
  marks: MarkValue[],
  scoreDecimals: number,
): TotalOutcome {
  const byComponent = new Map(marks.map((m) => [m.componentId, m]));

  const missing: string[] = [];
  let earned = 0;
  let applicableWeight = 0;

  for (const component of components) {
    const mark = byComponent.get(component.id);

    if (!mark || mark.specialCode === 'INCOMPLETE') {
      // An optional component nobody marked simply does not apply.
      if (component.isRequired) missing.push(component.code);
      continue;
    }

    if (mark.specialCode === 'EXEMPT') continue;

    applicableWeight += component.weightPercent;

    if (mark.specialCode === 'ABSENT') continue;

    earned += (mark.rawScore ?? 0) / component.maxRawScore * component.weightPercent;
  }

  if (missing.length > 0) return { kind: 'INCOMPLETE', missing };
  if (applicableWeight === 0) return { kind: 'FULLY_EXEMPT' };

  // Re-normalise. With no exemptions applicableWeight is 100 and this is a
  // no-op, which is the case that must not drift.
  const total = (earned / applicableWeight) * 100;

  // Rounded BEFORE grading, so the number that picks the band is the same
  // number printed on the report card. Rounding after would let a 79.4 display
  // as 79 and still be graded as an 80.
  return { kind: 'TOTAL', total: clamp(roundHalfUp(total, scoreDecimals), 0, 100) };
}

/**
 * The band a score falls into: the highest one whose lower bound it reaches.
 *
 * Bands carry a lower bound only, so there is nothing to fall between. The
 * database separately refuses to activate a scale that has no band at 0, which
 * is the one place this lookup could otherwise return nothing.
 */
export function bandFor(bands: Band[], score: number): Band | null {
  let best: Band | null = null;
  for (const band of bands) {
    if (score >= band.minScore && (best === null || band.minScore > best.minScore)) {
      best = band;
    }
  }
  return best;
}

export interface Rankable {
  courseEnrollmentId: string;
  total: number | null;
}

export interface Ranking {
  position: number | null;
  tied: boolean;
}

/**
 * Standard competition ranking: 1, 2, 2, 4.
 *
 * Two pupils on 84 are second EQUAL — not second and third by whichever row
 * the database returned first. `tied` is stored so a report card can print
 * "2nd equal" rather than implying a distinction that was never earned.
 *
 * Pupils with no total are unranked rather than ranked last: an outstanding
 * mark is not the same as a bad one.
 */
export function assignPositions(rows: Rankable[]): Map<string, Ranking> {
  const ranked = rows
    .filter((r): r is Rankable & { total: number } => r.total !== null)
    .sort((a, b) => b.total - a.total);

  const result = new Map<string, Ranking>();
  for (const row of rows) result.set(row.courseEnrollmentId, { position: null, tied: false });

  let index = 0;
  while (index < ranked.length) {
    const score = ranked[index]!.total;
    const group = ranked.filter((r) => r.total === score);
    const position = index + 1;
    for (const row of group) {
      result.set(row.courseEnrollmentId, { position, tied: group.length > 1 });
    }
    index += group.length;
  }

  return result;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
