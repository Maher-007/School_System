/**
 * Academic period request shapes — 02-api-surface.md §8.
 *
 * Note what is ABSENT: `periodType`. It is derived server-side from the level,
 * because a level already declares whether it runs terms or semesters. Asking
 * the client to repeat it would invite a mismatch that the composite foreign
 * key would then reject with a database error — correct, but a poor answer to
 * a question the client should never have been asked.
 */

import { z } from 'zod';

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in the form 2026-09-01.')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'That is not a real date.');

const uuid = z.string().uuid('That is not a valid identifier.');

export const createAcademicPeriodSchema = z
  .object({
    academicYearId: uuid,
    levelId: uuid,
    /** Term 1-3, or Semester 1-2 plus an optional summer session. */
    sequence: z.coerce.number().int().min(1).max(4),
    name: z.string().trim().min(1).max(60),
    startDate: isoDate,
    endDate: isoDate,
    /** SUMMER is refused for term-based levels, by CHECK constraint. */
    kind: z.enum(['REGULAR', 'SUMMER']).default('REGULAR'),
    marksEntryDeadline: z.string().datetime().optional(),
    nextPeriodStartsOn: isoDate.optional(),
  })
  .strict()
  .refine((v) => v.startDate <= v.endDate, {
    message: 'The end date must not come before the start date.',
    path: ['endDate'],
  });

export type CreateAcademicPeriodInput = z.infer<typeof createAcademicPeriodSchema>;

export const listAcademicPeriodsSchema = z
  .object({
    academicYearId: uuid.optional(),
    levelId: uuid.optional(),
    status: z.enum(['PLANNED', 'OPEN', 'MARKS_ENTRY_CLOSED', 'CLOSED']).optional(),
  })
  .strict();

export type ListAcademicPeriodsQuery = z.infer<typeof listAcademicPeriodsSchema>;

/**
 * Status moves in one direction: PLANNED -> OPEN -> MARKS_ENTRY_CLOSED ->
 * CLOSED. Reopening is a deliberate administrative act, not a status flip.
 */
export const updatePeriodStatusSchema = z
  .object({ status: z.enum(['PLANNED', 'OPEN', 'MARKS_ENTRY_CLOSED', 'CLOSED']) })
  .strict();

export type UpdatePeriodStatusInput = z.infer<typeof updatePeriodStatusSchema>;

export const currentPeriodSchema = z.object({ levelId: uuid }).strict();
export type CurrentPeriodQuery = z.infer<typeof currentPeriodSchema>;
