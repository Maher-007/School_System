/**
 * Assembling a report card — 01-database-schema.md §14.
 *
 * PURE FUNCTIONS, NO DATABASE. The aggregation a parent reads at the top of
 * the report — the average, the position, the GPA — is arithmetic worth being
 * able to check on its own, for the same reason §13's grading is.
 *
 * The one rule that governs everything here: JHS/SHS AND UNIVERSITY PRODUCE
 * DIFFERENT CARDS. A term card carries an average and a class position; a
 * semester card carries a GPA and a CGPA. Neither set is forced onto the
 * other, and the database refuses a card that mixes them.
 */

import { assignPositions, roundHalfUp, type Ranking } from '../results/grading';

export interface ResultForCard {
  studentId: string;
  courseEnrollmentId: string;
  totalScore: number | null;
  gradePoint: number | null;
  creditHours: number | null;
  qualityPoints: number | null;
  isPass: boolean | null;
}

export interface TermAggregate {
  subjectsCount: number;
  totalScoreSum: number | null;
  overallAverage: number | null;
}

export interface SemesterAggregate {
  creditsAttempted: number;
  creditsEarned: number;
  qualityPoints: number;
  gpa: number | null;
}

/**
 * The JHS/SHS top line: how many subjects, their sum, and the average.
 *
 * Subjects with no score are EXCLUDED from the average rather than counted as
 * zero. A pupil whose art mark never arrived has not failed art, and averaging
 * a missing mark as zero would move their overall position for a reason that
 * has nothing to do with them.
 */
export function aggregateTerm(results: ResultForCard[]): TermAggregate {
  const scored = results.filter(
    (r): r is ResultForCard & { totalScore: number } => r.totalScore !== null,
  );

  if (scored.length === 0) {
    return { subjectsCount: results.length, totalScoreSum: null, overallAverage: null };
  }

  const sum = scored.reduce((total, r) => total + r.totalScore, 0);

  return {
    subjectsCount: results.length,
    totalScoreSum: roundHalfUp(sum, 2),
    overallAverage: roundHalfUp(sum / scored.length, 2),
  };
}

/**
 * The University top line.
 *
 * CREDITS ATTEMPTED counts every course taken; CREDITS EARNED counts only
 * those passed. The GPA divides quality points by credits ATTEMPTED, because a
 * failed course still weighs on the average — that is the whole point of a
 * grade point average, and dividing by credits earned would quietly erase
 * failures from a student's record.
 */
export function aggregateSemester(results: ResultForCard[]): SemesterAggregate {
  let creditsAttempted = 0;
  let creditsEarned = 0;
  let qualityPoints = 0;

  for (const result of results) {
    // A course with no credit hours cannot contribute to a GPA in either
    // direction; it is carried on the card but not in the arithmetic.
    if (result.creditHours === null || result.gradePoint === null) continue;

    creditsAttempted += result.creditHours;
    qualityPoints += result.qualityPoints ?? result.gradePoint * result.creditHours;
    if (result.isPass) creditsEarned += result.creditHours;
  }

  return {
    creditsAttempted: roundHalfUp(creditsAttempted, 1),
    creditsEarned: roundHalfUp(creditsEarned, 1),
    qualityPoints: roundHalfUp(qualityPoints, 2),
    gpa: creditsAttempted === 0 ? null : roundHalfUp(qualityPoints / creditsAttempted, 2),
  };
}

/**
 * The cumulative figures, carried forward from every previous semester.
 *
 * A CGPA is computed from the TOTALS, never by averaging the per-semester
 * GPAs. Averaging averages weights a four-credit semester the same as a
 * sixteen-credit one, and the number that comes out is not a CGPA — it just
 * looks enough like one that nobody checks.
 */
export function accumulate(
  priorCredits: number,
  priorQualityPoints: number,
  semester: SemesterAggregate,
): { cumulativeCredits: number; cumulativeQualityPoints: number; cgpa: number | null } {
  const cumulativeCredits = roundHalfUp(priorCredits + semester.creditsAttempted, 1);
  const cumulativeQualityPoints = roundHalfUp(priorQualityPoints + semester.qualityPoints, 2);

  return {
    cumulativeCredits,
    cumulativeQualityPoints,
    cgpa:
      cumulativeCredits === 0
        ? null
        : roundHalfUp(cumulativeQualityPoints / cumulativeCredits, 2),
  };
}

/**
 * Overall position within the class, by average.
 *
 * Reuses §13's ranking so that a tie on the report card behaves exactly as a
 * tie in a single subject does: shared position, `tied` recorded, and the next
 * position skipped.
 */
export function rankByAverage(
  averages: Array<{ studentId: string; average: number | null }>,
): Map<string, Ranking> {
  const ranked = assignPositions(
    averages.map((a) => ({ courseEnrollmentId: a.studentId, total: a.average })),
  );
  return ranked;
}

/**
 * Whether the subject high score may be shown.
 *
 * In a very small class the highest mark identifies one child to every other
 * parent who reads the report (§14, A26). Four is the smallest class where the
 * top score does not immediately name someone to a parent who knows their own
 * child's mark and the class size.
 */
export const SMALL_CLASS_THRESHOLD = 4;

export function classHighestFor(scores: number[]): number | null {
  if (scores.length < SMALL_CLASS_THRESHOLD) return null;
  return Math.max(...scores);
}

export function classAverageFor(scores: number[]): number | null {
  if (scores.length === 0) return null;
  return roundHalfUp(scores.reduce((sum, s) => sum + s, 0) / scores.length, 2);
}
