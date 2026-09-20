/**
 * Course catalogue request shapes — 02-api-surface.md §8.
 *
 * `periodType` is absent for the same reason it is absent from periods: the
 * level already declares it. `creditHours` is optional here and validated
 * against the level in the repository, so the caller gets a sentence rather
 * than a constraint violation.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');

export const ROOM_TYPES = [
  'CLASSROOM',
  'LECTURE_HALL',
  'SCIENCE_LAB',
  'ICT_LAB',
  'LIBRARY',
  'AUDITORIUM',
  'WORKSHOP',
  'SPORTS_FACILITY',
  'EXAM_HALL',
  'OTHER',
] as const;

export const createCourseSchema = z
  .object({
    levelId: uuid,
    departmentId: uuid.optional(),

    /** e.g. MATH-CORE, CSC201. Upper-cased on the way in so lookups are stable. */
    code: z
      .string()
      .trim()
      .min(2)
      .max(20)
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'Use letters, digits and hyphens, starting with a letter or digit.')
      .transform((v) => v.toUpperCase()),

    name: z.string().trim().min(1).max(120),
    /** For dense timetable grids and SMS, where the full name will not fit. */
    shortName: z.string().trim().min(1).max(20).optional(),
    description: z.string().trim().max(1000).optional(),
    isCore: z.boolean().default(false),

    /** Required for semester levels, forbidden for term levels. */
    creditHours: z.coerce.number().positive().max(99).optional(),

    periodsPerWeek: z.coerce.number().int().min(1).max(40),
    /** Consecutive periods per lesson; a double period is 2. */
    sessionLength: z.coerce.number().int().min(1).max(4).default(1),

    requiredRoomType: z.enum(ROOM_TYPES).optional(),
  })
  .strict();

export type CreateCourseInput = z.infer<typeof createCourseSchema>;

export const updateCourseSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    shortName: z.string().trim().min(1).max(20).optional(),
    description: z.string().trim().max(1000).optional(),
    isCore: z.boolean().optional(),
    creditHours: z.coerce.number().positive().max(99).optional(),
    periodsPerWeek: z.coerce.number().int().min(1).max(40).optional(),
    sessionLength: z.coerce.number().int().min(1).max(4).optional(),
    requiredRoomType: z.enum(ROOM_TYPES).optional(),
    /** Courses are retired, never deleted: history points at them. */
    isActive: z.boolean().optional(),
  })
  .strict();

export type UpdateCourseInput = z.infer<typeof updateCourseSchema>;

export const listCoursesSchema = z
  .object({
    levelId: uuid.optional(),
    departmentId: uuid.optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    search: z.string().trim().min(1).max(60).optional(),
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type ListCoursesQuery = z.infer<typeof listCoursesSchema>;
