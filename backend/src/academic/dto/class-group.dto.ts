/**
 * Class group request shapes — 02-api-surface.md §8.
 *
 * `levelId` is absent by design: a year group already belongs to a level, so
 * the class inherits it. Accepting both would invite a mismatch that the
 * composite foreign key would then reject with a database error.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');

export const createClassGroupSchema = z
  .object({
    academicYearId: uuid,
    /** The level comes from here. */
    yearGroupId: uuid,
    programmeId: uuid.optional(),

    /** e.g. 2SCI-A */
    code: z
      .string()
      .trim()
      .min(2)
      .max(20)
      .regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/, 'Use letters, digits and hyphens.')
      .transform((v) => v.toUpperCase()),

    name: z.string().trim().min(1).max(120),

    /** The form master or mistress. Must be a member of staff. */
    classTeacherUserId: uuid.optional(),
    capacity: z.coerce.number().int().min(1).max(500).optional(),
  })
  .strict();

export type CreateClassGroupInput = z.infer<typeof createClassGroupSchema>;

export const updateClassGroupSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    /** Null clears the assignment, for a class between form teachers. */
    classTeacherUserId: uuid.nullable().optional(),
    capacity: z.coerce.number().int().min(1).max(500).nullable().optional(),
    programmeId: uuid.nullable().optional(),
  })
  .strict();

export type UpdateClassGroupInput = z.infer<typeof updateClassGroupSchema>;

export const listClassGroupsSchema = z
  .object({
    academicYearId: uuid.optional(),
    levelId: uuid.optional(),
    yearGroupId: uuid.optional(),
    classTeacherUserId: uuid.optional(),
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export type ListClassGroupsQuery = z.infer<typeof listClassGroupsSchema>;
