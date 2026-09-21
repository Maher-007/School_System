/**
 * Running the school day to day — 02-api-surface.md §7, §8.
 *
 * These are the shapes that were missing: creating a level, opening an
 * offering, putting a teacher in front of it and pupils into it. Everything
 * downstream — attendance, marks, results, report cards — already existed and
 * had to be set up by hand against the database.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in the form 2026-09-20.')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'That is not a real date.');

// ── Levels ───────────────────────────────────────────────────────────────────

/**
 * A level is the thing that decides terms versus semesters for everything
 * beneath it (§3.1), so `periodType` is required and immutable afterwards:
 * the composite foreign keys carrying it down to courses, offerings and
 * report cards make a change unrepresentable rather than merely unwise.
 */
export const createLevelSchema = z
  .object({
    code: z.string().trim().min(2).max(20).toUpperCase(),
    name: z.string().trim().min(2).max(120),
    periodType: z.enum(['TERM', 'SEMESTER']),
    periodsPerYear: z.coerce.number().int().min(1).max(6),
    sortOrder: z.coerce.number().int().min(0).max(100).optional(),
  })
  .strict()
  .refine((v) => v.periodType !== 'SEMESTER' || v.periodsPerYear <= 3, {
    message: 'A semester level normally runs two or three semesters a year.',
    path: ['periodsPerYear'],
  });

export type CreateLevelInput = z.infer<typeof createLevelSchema>;

/** `periodType` is absent on purpose — see the note above. */
export const updateLevelSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    sortOrder: z.coerce.number().int().min(0).max(100).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change.' });

export type UpdateLevelInput = z.infer<typeof updateLevelSchema>;

// ── Course offerings ─────────────────────────────────────────────────────────

export const createOfferingSchema = z
  .object({
    academicPeriodId: uuid,
    courseId: uuid,
    /** One section per subject is the JHS/SHS norm; a lecture may run several. */
    sectionCode: z.string().trim().min(1).max(8).toUpperCase().optional(),
    displayName: z.string().trim().min(2).max(120).optional(),
    periodsPerWeek: z.coerce.number().int().min(1).max(40),
    sessionLength: z.coerce.number().int().min(1).max(4).optional(),
    /**
     * A SNAPSHOT of the catalogue value, required exactly when the level runs
     * semesters. A CHECK constraint says the same thing; stating it here means
     * the reply explains why rather than naming a constraint.
     */
    creditHours: z.coerce.number().min(0.5).max(30).optional(),
    maxEnrollment: z.coerce.number().int().min(1).max(1000).optional(),
  })
  .strict();

export type CreateOfferingInput = z.infer<typeof createOfferingSchema>;

export const listOfferingsSchema = z
  .object({
    academicPeriodId: uuid.optional(),
    courseId: uuid.optional(),
    status: z.enum(['PLANNED', 'ACTIVE', 'CLOSED', 'CANCELLED']).optional(),
  })
  .strict();

export type ListOfferingsQuery = z.infer<typeof listOfferingsSchema>;

// ── Teacher assignments ──────────────────────────────────────────────────────

export const assignTeacherSchema = z
  .object({
    teacherUserId: uuid,
    role: z.enum(['LEAD', 'CO_TEACHER', 'ASSISTANT']).optional(),
  })
  .strict();

export type AssignTeacherInput = z.infer<typeof assignTeacherSchema>;

// ── Course enrolments ────────────────────────────────────────────────────────

export const enrolStudentsSchema = z
  .object({
    /** A whole class at once is the normal case, so this takes a list. */
    studentIds: z.array(uuid).min(1).max(200),
  })
  .strict()
  .refine((v) => new Set(v.studentIds).size === v.studentIds.length, {
    message: 'The same pupil appears twice.',
    path: ['studentIds'],
  });

export type EnrolStudentsInput = z.infer<typeof enrolStudentsSchema>;

export const dropEnrollmentSchema = z
  .object({
    /**
     * Required. A dropped enrolment stops counting towards attendance,
     * results and positions, and "why" is the first thing asked afterwards.
     */
    reason: z.string().trim().min(3).max(300),
  })
  .strict();

export type DropEnrollmentInput = z.infer<typeof dropEnrollmentSchema>;

// ── Class group enrolments ───────────────────────────────────────────────────

export const addToClassSchema = z
  .object({
    studentIds: z.array(uuid).min(1).max(200),
    startDate: isoDate.optional(),
  })
  .strict()
  .refine((v) => new Set(v.studentIds).size === v.studentIds.length, {
    message: 'The same pupil appears twice.',
    path: ['studentIds'],
  });

export type AddToClassInput = z.infer<typeof addToClassSchema>;

// ── Students ─────────────────────────────────────────────────────────────────

/**
 * Creating a pupil creates their USER ACCOUNT too, in one transaction.
 *
 * A student row without a user is unreachable — no name, no login, nothing to
 * link a guardian to — so the two are never created separately. The account
 * starts INVITED with no password: an admission is not a decision that
 * somebody may sign in yet.
 */
export const createStudentSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    middleName: z.string().trim().max(80).optional(),
    admissionNumber: z.string().trim().min(2).max(40).toUpperCase(),
    currentLevelId: uuid,
    currentProgrammeId: uuid.optional(),
    admissionDate: isoDate,
    dateOfBirth: isoDate.optional(),
    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'UNDISCLOSED']).optional(),
    boardingStatus: z.enum(['DAY', 'BOARDER']).optional(),
    homeAddress: z.string().trim().max(300).optional(),
    previousSchool: z.string().trim().max(160).optional(),
  })
  .strict();

export type CreateStudentInput = z.infer<typeof createStudentSchema>;

export const updateStudentSchema = z
  .object({
    currentLevelId: uuid.optional(),
    currentProgrammeId: uuid.optional(),
    boardingStatus: z.enum(['DAY', 'BOARDER']).optional(),
    homeAddress: z.string().trim().max(300).optional(),
    previousSchool: z.string().trim().max(160).optional(),
    status: z
      .enum(['ACTIVE', 'SUSPENDED', 'DEFERRED', 'WITHDRAWN', 'TRANSFERRED_OUT', 'GRADUATED'])
      .optional(),
    exitDate: isoDate.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change.' })
  /**
   * A pupil who has left has a date attached. Without it the record says they
   * are gone but not when, which is exactly what a transcript needs.
   */
  .refine(
    (v) =>
      !v.status ||
      v.status === 'ACTIVE' ||
      v.exitDate !== undefined,
    { message: 'Give the date the pupil left.', path: ['exitDate'] },
  );

export type UpdateStudentInput = z.infer<typeof updateStudentSchema>;

export const listStudentsSchema = z
  .object({
    levelId: uuid.optional(),
    classGroupId: uuid.optional(),
    status: z
      .enum(['ACTIVE', 'SUSPENDED', 'DEFERRED', 'WITHDRAWN', 'TRANSFERRED_OUT', 'GRADUATED'])
      .optional(),
    search: z.string().trim().min(1).max(80).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

export type ListStudentsQuery = z.infer<typeof listStudentsSchema>;
