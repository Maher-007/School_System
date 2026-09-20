/**
 * Attendance request shapes — 02-api-surface.md §11.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in the form 2026-09-20.')
  .refine((v) => !Number.isNaN(Date.parse(v)), 'That is not a real date.');

export const listSessionsSchema = z
  .object({
    date: isoDate.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    /** Only registers still to be taken — the teacher dashboard's default. */
    pending: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

export type ListSessionsQuery = z.infer<typeof listSessionsSchema>;

export const createSessionSchema = z
  .object({
    courseOfferingId: uuid,
    sessionDate: isoDate,
    /** 24-hour clock, in the institution's timezone. */
    startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 08:00.'),
    endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 08:40.'),
  })
  .strict()
  .refine((v) => v.endTime > v.startTime, {
    message: 'The lesson must end after it starts.',
    path: ['endTime'],
  });

export type CreateSessionInput = z.infer<typeof createSessionSchema>;

/**
 * One pupil's mark. `minutesLate` belongs to a LATE mark and nothing else —
 * a CHECK constraint enforces the same rule, so this fails early with a
 * sentence rather than late with a constraint violation.
 */
export const attendanceMarkSchema = z
  .object({
    studentId: uuid,
    status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']),
    minutesLate: z.coerce.number().int().min(1).max(600).optional(),
    excuseNote: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((v) => v.status === 'LATE' || v.minutesLate === undefined, {
    message: 'Minutes late only apply to a pupil marked late.',
    path: ['minutesLate'],
  });

export const submitRegisterSchema = z
  .object({
    marks: z.array(attendanceMarkSchema).min(1).max(200),
  })
  .strict()
  .refine(
    (v) => new Set(v.marks.map((m) => m.studentId)).size === v.marks.length,
    { message: 'The same pupil appears twice in this register.', path: ['marks'] },
  );

export type SubmitRegisterInput = z.infer<typeof submitRegisterSchema>;
