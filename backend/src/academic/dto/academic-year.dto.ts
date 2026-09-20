/**
 * Academic year request shapes — 02-api-surface.md §8.
 */

import { z } from 'zod';

/** A calendar date with no timezone. A year boundary is a date, not an instant. */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in the form 2026-09-01.')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'That is not a real date.');

export const createAcademicYearSchema = z
  .object({
    /**
     * Ghanaian convention spans two calendar years: "2026/2027". Enforced as a
     * shape so the list sorts predictably and nobody invents "2026-27".
     */
    name: z
      .string()
      .trim()
      .regex(/^\d{4}\/\d{4}$/, 'Use the form 2026/2027.'),
    startDate: isoDate,
    endDate: isoDate,
  })
  .strict()
  .refine((v) => v.startDate < v.endDate, {
    message: 'The end date must come after the start date.',
    path: ['endDate'],
  })
  .refine((v) => Number(v.name.slice(5)) === Number(v.name.slice(0, 4)) + 1, {
    message: 'The two years must be consecutive, for example 2026/2027.',
    path: ['name'],
  });

export type CreateAcademicYearInput = z.infer<typeof createAcademicYearSchema>;

export const listAcademicYearsSchema = z
  .object({
    status: z.enum(['PLANNING', 'ACTIVE', 'CLOSED']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type ListAcademicYearsQuery = z.infer<typeof listAcademicYearsSchema>;
