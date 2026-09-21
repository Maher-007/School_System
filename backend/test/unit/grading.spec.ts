/**
 * The grading arithmetic, on its own.
 *
 * These are the numbers a parent may one day ask to have explained, so they
 * are tested where they can be read: no database, no HTTP, no fixtures.
 */

import {
  assignPositions,
  bandFor,
  computeTotal,
  roundHalfUp,
  type Band,
  type ComponentWeight,
} from '../../src/results/grading';

/** The common Ghanaian shape: class score out of 30, exam out of 100. */
const CA: ComponentWeight = {
  id: 'ca',
  code: 'CA',
  weightPercent: 30,
  maxRawScore: 30,
  isRequired: true,
};
const EXAM: ComponentWeight = {
  id: 'exam',
  code: 'EXAM',
  weightPercent: 70,
  maxRawScore: 100,
  isRequired: true,
};
const SCHEME = [CA, EXAM];

const BANDS: Band[] = [
  { id: 'a1', minScore: 80, gradeLabel: 'A1', gradePoint: 4, isPass: true },
  { id: 'b2', minScore: 70, gradeLabel: 'B2', gradePoint: 3, isPass: true },
  { id: 'c6', minScore: 50, gradeLabel: 'C6', gradePoint: 2, isPass: true },
  { id: 'f9', minScore: 0, gradeLabel: 'F9', gradePoint: 0, isPass: false },
];

const score = (componentId: string, rawScore: number) => ({
  componentId,
  rawScore,
  specialCode: null,
});

describe('roundHalfUp', () => {
  it('rounds a half up, not to even', () => {
    // Math.round happens to agree here; toFixed and banker's rounding do not.
    expect(roundHalfUp(2.5, 0)).toBe(3);
    expect(roundHalfUp(3.5, 0)).toBe(4);
  });

  it('survives the binary representation of 8.575', () => {
    // 8.575 is stored as 8.574999999999999289..., so a naive scale-and-round
    // gives 8.57. That is one penny in accounting and one grade in a school.
    expect(roundHalfUp(8.575, 2)).toBe(8.58);
  });

  it('does not promote a score that genuinely sits below the boundary', () => {
    expect(roundHalfUp(79.4, 0)).toBe(79);
    expect(roundHalfUp(79.49999, 0)).toBe(79);
  });
});

describe('computeTotal', () => {
  it('weights each component by its share, out of its own maximum', () => {
    // CA 24/30 = 80% of 30 = 24.0; EXAM 65/100 = 65% of 70 = 45.5; total 69.5,
    // rounded half-up to 70.
    const outcome = computeTotal(SCHEME, [score('ca', 24), score('exam', 65)], 0);
    expect(outcome).toEqual({ kind: 'TOTAL', total: 70 });
  });

  it('keeps the decimals when the scale asks for them', () => {
    const outcome = computeTotal(SCHEME, [score('ca', 24), score('exam', 65)], 1);
    expect(outcome).toEqual({ kind: 'TOTAL', total: 69.5 });
  });

  it('reports INCOMPLETE rather than inventing a total', () => {
    // The alternative is treating the missing exam as zero, which would put
    // this pupil on 24 and send a failing grade home for work not yet marked.
    const outcome = computeTotal(SCHEME, [score('ca', 24)], 0);
    expect(outcome).toEqual({ kind: 'INCOMPLETE', missing: ['EXAM'] });
  });

  it('counts ABSENT as zero, because that is what missing the exam means', () => {
    const outcome = computeTotal(
      SCHEME,
      [score('ca', 30), { componentId: 'exam', rawScore: null, specialCode: 'ABSENT' }],
      0,
    );
    expect(outcome).toEqual({ kind: 'TOTAL', total: 30 });
  });

  it('re-normalises around an EXEMPT component instead of capping the total', () => {
    // Exempt from the 30% coursework, 65/100 in the exam. Marked out of the
    // exam alone that is 65 — not the 45.5 a pupil would get if the waived
    // weight were quietly left in the denominator.
    const outcome = computeTotal(
      SCHEME,
      [{ componentId: 'ca', rawScore: null, specialCode: 'EXEMPT' }, score('exam', 65)],
      0,
    );
    expect(outcome).toEqual({ kind: 'TOTAL', total: 65 });
  });

  it('treats INCOMPLETE as outstanding, not as a waiver', () => {
    const outcome = computeTotal(
      SCHEME,
      [score('ca', 24), { componentId: 'exam', rawScore: null, specialCode: 'INCOMPLETE' }],
      0,
    );
    expect(outcome).toEqual({ kind: 'INCOMPLETE', missing: ['EXAM'] });
  });

  it('reports FULLY_EXEMPT rather than a total of zero', () => {
    const outcome = computeTotal(
      SCHEME,
      [
        { componentId: 'ca', rawScore: null, specialCode: 'EXEMPT' },
        { componentId: 'exam', rawScore: null, specialCode: 'EXEMPT' },
      ],
      0,
    );
    expect(outcome).toEqual({ kind: 'FULLY_EXEMPT' });
  });

  it('ignores an optional component nobody marked', () => {
    const optional: ComponentWeight = { ...CA, isRequired: false };
    const outcome = computeTotal([optional, EXAM], [score('exam', 70)], 0);
    expect(outcome).toEqual({ kind: 'TOTAL', total: 70 });
  });

  it('awards 100 for full marks everywhere', () => {
    const outcome = computeTotal(SCHEME, [score('ca', 30), score('exam', 100)], 0);
    expect(outcome).toEqual({ kind: 'TOTAL', total: 100 });
  });

  it('handles a three-component University-style scheme', () => {
    // Nothing in the code knows about 30/70; it is handed 20/20/60 and works.
    const scheme: ComponentWeight[] = [
      { id: 'q', code: 'QUIZ', weightPercent: 20, maxRawScore: 20, isRequired: true },
      { id: 'p', code: 'PROJECT', weightPercent: 20, maxRawScore: 50, isRequired: true },
      { id: 'f', code: 'FINAL', weightPercent: 60, maxRawScore: 100, isRequired: true },
    ];
    // 15/20 -> 15; 40/50 -> 16; 72/100 -> 43.2. Total 74.2, to one place.
    const outcome = computeTotal(scheme, [score('q', 15), score('p', 40), score('f', 72)], 1);
    expect(outcome).toEqual({ kind: 'TOTAL', total: 74.2 });
  });
});

describe('bandFor', () => {
  it('picks the highest band the score reaches', () => {
    expect(bandFor(BANDS, 85)?.gradeLabel).toBe('A1');
    expect(bandFor(BANDS, 70)?.gradeLabel).toBe('B2');
    expect(bandFor(BANDS, 69)?.gradeLabel).toBe('C6');
  });

  it('treats the lower bound as inclusive', () => {
    expect(bandFor(BANDS, 80)?.gradeLabel).toBe('A1');
    expect(bandFor(BANDS, 79.99)?.gradeLabel).toBe('B2');
  });

  it('gives a very low score the bottom band rather than nothing', () => {
    expect(bandFor(BANDS, 0)?.gradeLabel).toBe('F9');
    expect(bandFor(BANDS, 3)?.gradeLabel).toBe('F9');
  });

  it('is unaffected by the order the bands arrive in', () => {
    const shuffled = [BANDS[3]!, BANDS[0]!, BANDS[2]!, BANDS[1]!];
    expect(bandFor(shuffled, 72)?.gradeLabel).toBe('B2');
  });
});

describe('assignPositions', () => {
  it('ranks highest first', () => {
    const positions = assignPositions([
      { courseEnrollmentId: 'a', total: 55 },
      { courseEnrollmentId: 'b', total: 91 },
      { courseEnrollmentId: 'c', total: 70 },
    ]);
    expect(positions.get('b')).toEqual({ position: 1, tied: false });
    expect(positions.get('c')).toEqual({ position: 2, tied: false });
    expect(positions.get('a')).toEqual({ position: 3, tied: false });
  });

  it('gives tied pupils the same position and skips the next', () => {
    // 1, 2, 2, 4 — not 1, 2, 3, 4, and not decided by row order.
    const positions = assignPositions([
      { courseEnrollmentId: 'a', total: 91 },
      { courseEnrollmentId: 'b', total: 84 },
      { courseEnrollmentId: 'c', total: 84 },
      { courseEnrollmentId: 'd', total: 60 },
    ]);
    expect(positions.get('a')).toEqual({ position: 1, tied: false });
    expect(positions.get('b')).toEqual({ position: 2, tied: true });
    expect(positions.get('c')).toEqual({ position: 2, tied: true });
    expect(positions.get('d')).toEqual({ position: 4, tied: false });
  });

  it('leaves a pupil with no total unranked, not last', () => {
    // An outstanding mark is not a bad mark.
    const positions = assignPositions([
      { courseEnrollmentId: 'a', total: 40 },
      { courseEnrollmentId: 'b', total: null },
    ]);
    expect(positions.get('a')).toEqual({ position: 1, tied: false });
    expect(positions.get('b')).toEqual({ position: null, tied: false });
  });

  it('copes with everybody tied', () => {
    const positions = assignPositions([
      { courseEnrollmentId: 'a', total: 50 },
      { courseEnrollmentId: 'b', total: 50 },
      { courseEnrollmentId: 'c', total: 50 },
    ]);
    for (const id of ['a', 'b', 'c']) {
      expect(positions.get(id)).toEqual({ position: 1, tied: true });
    }
  });
});
