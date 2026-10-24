import { describe, expect, it } from 'vitest';
import { parseCell } from '../pages/teacher/MarksPages';
import { formatDate, humanise, ordinal, periodLabel, position, score } from './format';

describe('positions', () => {
  it.each([
    [1, '1st'], [2, '2nd'], [3, '3rd'], [4, '4th'], [11, '11th'], [12, '12th'], [13, '13th'],
    [21, '21st'], [22, '22nd'], [23, '23rd'], [101, '101st'], [111, '111th'],
  ])('%i is %s', (n, text) => {
    expect(ordinal(n)).toBe(text);
  });

  it('says "equal" for a shared position', () => {
    expect(position(2, true)).toBe('2nd equal');
    expect(position(2, false)).toBe('2nd');
    expect(position(null)).toBe('—');
  });
});

describe('dates', () => {
  it('does not shift a date-only value across a timezone', () => {
    expect(formatDate('2026-09-01')).toBe('1 Sep 2026');
  });

  it('shows a dash for nothing', () => {
    expect(formatDate(null)).toBe('—');
  });
});

describe('labels', () => {
  it('calls a semester level’s periods semesters and everything else terms', () => {
    expect(periodLabel('SEMESTER')).toBe('Semester');
    expect(periodLabel('TERM', true)).toBe('Terms');
    expect(humanise('MARKS_ENTRY_CLOSED')).toBe('Marks entry closed');
  });

  it('prints a score with only the decimals it has', () => {
    expect(score(70)).toBe('70');
    expect(score(45.5)).toBe('45.5');
    expect(score(71.33)).toBe('71.33');
    expect(score(null)).toBe('—');
  });
});

describe('a marks cell', () => {
  it('reads a score, a code, or nothing', () => {
    expect(parseCell('24')).toEqual({ rawScore: 24 });
    expect(parseCell(' 24.5 ')).toEqual({ rawScore: 24.5 });
    expect(parseCell('a')).toEqual({ specialCode: 'ABSENT' });
    expect(parseCell('Ex')).toEqual({ specialCode: 'EXEMPT' });
    expect(parseCell('i')).toEqual({ specialCode: 'INCOMPLETE' });
    expect(parseCell('')).toBeNull();
  });

  it('refuses what is neither', () => {
    expect(parseCell('abc')).toBe('invalid');
    expect(parseCell('-3')).toBe('invalid');
  });
});
