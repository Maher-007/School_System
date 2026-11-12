import { describe, expect, it } from 'vitest';
import type { Schemas } from '../../src/api/client';
import { STARTER_BANDS, bandProblem, nextOrdinal, optionalNumber, scalesFor, schemesFor, weightTotal } from './setup';

function scheme(over: Partial<Schemas['SchemeOut']>): Schemas['SchemeOut'] {
  return {
    id: 's',
    name: 'Scheme',
    levelId: null,
    courseId: null,
    isDefault: false,
    status: 'ACTIVE',
    lockedAt: null,
    components: [],
    ...over,
  };
}

describe('weightTotal', () => {
  it('adds weights exactly, with no floating-point drift', () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point; a total shown as
    // 99.99999 when the parts are 33.33/33.33/33.34 would block a valid scheme.
    expect(weightTotal([{ weight: '33.33' }, { weight: '33.33' }, { weight: '33.34' }])).toBe(100);
    expect(weightTotal([{ weight: '0.1' }, { weight: '0.2' }])).toBe(0.3);
  });

  it('counts a blank or half-typed weight as nothing', () => {
    expect(weightTotal([{ weight: '30' }, { weight: '' }, { weight: '-' }])).toBe(30);
  });
});

describe('schemesFor', () => {
  const subject = { levelId: 'jhs', courseId: 'math' };

  it('leaves out retired schemes and those tied to another level or subject', () => {
    const offered = schemesFor(subject, [
      scheme({ id: 'any' }),
      scheme({ id: 'retired', status: 'RETIRED' }),
      scheme({ id: 'shs', levelId: 'shs' }),
      scheme({ id: 'english', levelId: 'jhs', courseId: 'english' }),
    ]);
    expect(offered.map((s) => s.id)).toEqual(['any']);
  });

  it('puts the most specific first: the subject’s own, then the level’s, then any', () => {
    const offered = schemesFor(subject, [
      scheme({ id: 'any', name: 'A' }),
      scheme({ id: 'level', name: 'B', levelId: 'jhs' }),
      scheme({ id: 'own', name: 'C', levelId: 'jhs', courseId: 'math' }),
    ]);
    expect(offered.map((s) => s.id)).toEqual(['own', 'level', 'any']);
  });
});

describe('scalesFor', () => {
  it('offers active scales for this level or any level', () => {
    const base = { name: 'x', scaleType: 'GRADE_BANDS', version: 1, supersedesId: null, passMark: 40, scoreDecimals: 0, description: null, bands: [] };
    const offered = scalesFor({ levelId: 'jhs' }, [
      { ...base, id: 'any', levelId: null, status: 'ACTIVE' },
      { ...base, id: 'jhs', levelId: 'jhs', status: 'ACTIVE' },
      { ...base, id: 'shs', levelId: 'shs', status: 'ACTIVE' },
      { ...base, id: 'old', levelId: null, status: 'RETIRED' },
    ]);
    expect(offered.map((s) => s.id)).toEqual(['any', 'jhs']);
  });
});

describe('bandProblem', () => {
  it('accepts the starter bands', () => {
    expect(bandProblem(STARTER_BANDS, true)).toBeNull();
  });

  it('insists on a band at 0, so every score gets a grade', () => {
    const noFloor = STARTER_BANDS.filter((b) => b.minScore !== '0');
    expect(bandProblem(noFloor, false)).toMatch(/start at 0/);
  });

  it('refuses two bands at one score, or two with one grade', () => {
    expect(bandProblem([...STARTER_BANDS, { ...STARTER_BANDS[0]!, label: 'A+' }], false)).toMatch(/same score/);
    expect(bandProblem([...STARTER_BANDS, { ...STARTER_BANDS[0]!, minScore: '90' }], false)).toMatch(/same grade/);
  });

  it('asks for grade points only on a grade-point scale', () => {
    const noPoints = STARTER_BANDS.map((b) => ({ ...b, point: '' }));
    expect(bandProblem(noPoints, false)).toBeNull();
    expect(bandProblem(noPoints, true)).toMatch(/grade point/);
  });
});

describe('nextOrdinal', () => {
  it('is the year after the level’s highest, or 1 for a level with none', () => {
    const groups = [
      { id: 'a', levelId: 'jhs', ordinal: 1, code: 'JHS1', name: 'JHS 1' },
      { id: 'b', levelId: 'jhs', ordinal: 2, code: 'JHS2', name: 'JHS 2' },
    ];
    expect(nextOrdinal(groups, 'jhs')).toBe(3);
    expect(nextOrdinal(groups, 'shs')).toBe(1);
  });
});

describe('optionalNumber', () => {
  it('turns an empty field into null rather than 0', () => {
    expect(optionalNumber('  ')).toBeNull();
    expect(optionalNumber('40')).toBe(40);
  });
});
