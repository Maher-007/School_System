/**
 * The report card aggregation, on its own.
 *
 * These are the figures printed at the top of what a parent reads, and the
 * ones a University student's standing is judged on. Tested without a
 * database, for the same reason the grading arithmetic is.
 */

import {
  accumulate,
  aggregateSemester,
  aggregateTerm,
  classAverageFor,
  classHighestFor,
  rankByAverage,
  SMALL_CLASS_THRESHOLD,
  type ResultForCard,
} from '../../src/reports/report-builder';

const subject = (over: Partial<ResultForCard> = {}): ResultForCard => ({
  studentId: 's1',
  courseEnrollmentId: `e${Math.random()}`,
  totalScore: null,
  gradePoint: null,
  creditHours: null,
  qualityPoints: null,
  isPass: null,
  ...over,
});

describe('aggregateTerm', () => {
  it('sums and averages the scored subjects', () => {
    const result = aggregateTerm([
      subject({ totalScore: 70 }),
      subject({ totalScore: 80 }),
      subject({ totalScore: 90 }),
    ]);
    expect(result).toEqual({ subjectsCount: 3, totalScoreSum: 240, overallAverage: 80 });
  });

  it('excludes an unscored subject from the average but still counts it', () => {
    // A pupil whose art mark never arrived has not failed art. Averaging the
    // missing mark as zero would move their position for a reason that has
    // nothing to do with them.
    const result = aggregateTerm([
      subject({ totalScore: 70 }),
      subject({ totalScore: 80 }),
      subject({ totalScore: null }),
    ]);
    expect(result.subjectsCount).toBe(3);
    expect(result.overallAverage).toBe(75);
  });

  it('reports no average when nothing is scored', () => {
    const result = aggregateTerm([subject(), subject()]);
    expect(result).toEqual({ subjectsCount: 2, totalScoreSum: null, overallAverage: null });
  });

  it('keeps two decimal places on a recurring average', () => {
    // 70 + 71 + 73 = 214; 214/3 = 71.333...
    const result = aggregateTerm([
      subject({ totalScore: 70 }),
      subject({ totalScore: 71 }),
      subject({ totalScore: 73 }),
    ]);
    expect(result.overallAverage).toBe(71.33);
  });
});

describe('aggregateSemester', () => {
  const course = (creditHours: number, gradePoint: number, isPass: boolean) =>
    subject({ creditHours, gradePoint, qualityPoints: gradePoint * creditHours, isPass });

  it('computes the GPA from quality points over credits attempted', () => {
    // 3cr at 4.0 = 12, 3cr at 3.0 = 9, 2cr at 2.0 = 4 -> 25 over 8 = 3.125.
    const result = aggregateSemester([
      course(3, 4, true),
      course(3, 3, true),
      course(2, 2, true),
    ]);
    expect(result.creditsAttempted).toBe(8);
    expect(result.creditsEarned).toBe(8);
    expect(result.qualityPoints).toBe(25);
    expect(result.gpa).toBe(3.13);
  });

  it('divides by credits ATTEMPTED, so a failure still weighs', () => {
    // 3cr at 4.0 and 3cr failed at 0.0. Attempted 6, earned 3, GPA 2.00 — not
    // the 4.00 that dividing by credits earned would produce, which would
    // quietly erase the failure.
    const result = aggregateSemester([course(3, 4, true), course(3, 0, false)]);
    expect(result.creditsAttempted).toBe(6);
    expect(result.creditsEarned).toBe(3);
    expect(result.gpa).toBe(2);
  });

  it('ignores a course carrying no credit hours', () => {
    const result = aggregateSemester([course(3, 4, true), subject({ totalScore: 80 })]);
    expect(result.creditsAttempted).toBe(3);
    expect(result.gpa).toBe(4);
  });

  it('reports no GPA when nothing carries credit', () => {
    expect(aggregateSemester([subject({ totalScore: 80 })]).gpa).toBeNull();
  });
});

describe('accumulate', () => {
  it('computes the CGPA from totals, not by averaging GPAs', () => {
    // Prior: 30 credits, 96 quality points (CGPA 3.20).
    // This semester: 6 credits, 12 quality points (GPA 2.00).
    // Correct CGPA: 108/36 = 3.00.
    // Averaging the two GPAs would give (3.20 + 2.00)/2 = 2.60, which weights
    // a six-credit semester the same as a thirty-credit one.
    const semester = aggregateSemester([
      subject({ creditHours: 6, gradePoint: 2, qualityPoints: 12, isPass: true }),
    ]);
    const result = accumulate(30, 96, semester);

    expect(result.cumulativeCredits).toBe(36);
    expect(result.cumulativeQualityPoints).toBe(108);
    expect(result.cgpa).toBe(3);
  });

  it('handles a first semester, with nothing carried forward', () => {
    const semester = aggregateSemester([
      subject({ creditHours: 4, gradePoint: 3.5, qualityPoints: 14, isPass: true }),
    ]);
    const result = accumulate(0, 0, semester);
    expect(result.cumulativeCredits).toBe(4);
    expect(result.cgpa).toBe(3.5);
  });
});

describe('rankByAverage', () => {
  it('ranks by average and shares a tie', () => {
    const ranked = rankByAverage([
      { studentId: 'a', average: 71.33 },
      { studentId: 'b', average: 80 },
      { studentId: 'c', average: 80 },
      { studentId: 'd', average: 55 },
    ]);
    expect(ranked.get('b')).toEqual({ position: 1, tied: true });
    expect(ranked.get('c')).toEqual({ position: 1, tied: true });
    expect(ranked.get('a')).toEqual({ position: 3, tied: false });
    expect(ranked.get('d')).toEqual({ position: 4, tied: false });
  });

  it('leaves a pupil with no average unranked', () => {
    const ranked = rankByAverage([
      { studentId: 'a', average: 60 },
      { studentId: 'b', average: null },
    ]);
    expect(ranked.get('b')).toEqual({ position: null, tied: false });
  });
});

describe('class statistics', () => {
  it('suppresses the high score in a very small class', () => {
    // In a class of three the top mark identifies one child to every other
    // parent who reads the report.
    expect(classHighestFor([90, 70, 50])).toBeNull();
    expect(SMALL_CLASS_THRESHOLD).toBe(4);
  });

  it('shows the high score once the class is large enough', () => {
    expect(classHighestFor([90, 70, 50, 40])).toBe(90);
  });

  it('still reports the class average in a small class', () => {
    // The average does not single anyone out, so it is safe where the maximum
    // is not.
    expect(classAverageFor([90, 70, 50])).toBe(70);
  });

  it('reports no average for an empty class', () => {
    expect(classAverageFor([])).toBeNull();
  });
});
