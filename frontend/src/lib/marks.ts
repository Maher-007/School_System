/** Reading a mark as a teacher types it. */

export type Code = 'ABSENT' | 'EXEMPT' | 'INCOMPLETE';

/** What a cell holds while being typed: a score, a code, or nothing. */
export function parseCell(text: string): { rawScore: number } | { specialCode: Code } | null | 'invalid' {
  const value = text.trim().toUpperCase();
  if (value === '') return null;
  if (['A', 'ABS', 'ABSENT'].includes(value)) return { specialCode: 'ABSENT' };
  if (['E', 'EX', 'EXEMPT'].includes(value)) return { specialCode: 'EXEMPT' };
  if (['I', 'INC', 'INCOMPLETE'].includes(value)) return { specialCode: 'INCOMPLETE' };
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? { rawScore: number } : 'invalid';
}
