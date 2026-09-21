/**
 * Marks and results request shapes — 02-api-surface.md §12.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');

/**
 * One pupil's mark for one component.
 *
 * A SCORE OR A CODE, NEVER BOTH AND NEVER NEITHER — the same rule the `marks`
 * table enforces by CHECK. Stated here too so a mistake comes back as a
 * sentence the teacher can act on rather than as a constraint violation.
 */
export const markEntrySchema = z
  .object({
    studentId: uuid,
    assessmentComponentId: uuid,
    rawScore: z.coerce.number().min(0).max(1000).optional(),
    specialCode: z.enum(['ABSENT', 'EXEMPT', 'INCOMPLETE']).optional(),
  })
  .strict()
  .refine((v) => (v.rawScore === undefined) !== (v.specialCode === undefined), {
    message: 'Give either a score or a code such as ABSENT, not both and not neither.',
    path: ['rawScore'],
  });

export const enterMarksSchema = z
  .object({
    marks: z.array(markEntrySchema).min(1).max(500),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.marks.map((m) => `${m.studentId}:${m.assessmentComponentId}`)).size ===
      v.marks.length,
    {
      message: 'The same pupil appears twice for the same component.',
      path: ['marks'],
    },
  );

export type EnterMarksInput = z.infer<typeof enterMarksSchema>;

export const submitResultsSchema = z
  .object({
    /** Optional per-pupil remarks, applied as part of the same submission. */
    remarks: z
      .array(
        z
          .object({
            studentId: uuid,
            remark: z.string().trim().min(1).max(500),
          })
          .strict(),
      )
      .max(500)
      .optional(),
  })
  .strict();

export type SubmitResultsInput = z.infer<typeof submitResultsSchema>;

export const createSchemeSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    levelId: uuid.optional(),
    courseId: uuid.optional(),
    isDefault: z.boolean().optional(),
    components: z
      .array(
        z
          .object({
            code: z.string().trim().min(1).max(20).toUpperCase(),
            name: z.string().trim().min(2).max(120),
            componentGroup: z.enum(['CONTINUOUS_ASSESSMENT', 'EXAMINATION']),
            weightPercent: z.coerce.number().gt(0).max(100),
            maxRawScore: z.coerce.number().gt(0).max(1000),
            isRequired: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict()
  .refine((v) => new Set(v.components.map((c) => c.code)).size === v.components.length, {
    message: 'Two components share the same code.',
    path: ['components'],
  })
  /**
   * The database enforces this too, as a deferrable constraint trigger. It is
   * repeated here because "your weights come to 90%" is a far more useful reply
   * than a rejected transaction, and because the message names the number.
   */
  .refine(
    (v) =>
      Math.abs(v.components.reduce((sum, c) => sum + c.weightPercent, 0) - 100) < 0.005,
    {
      message: 'Component weights must add up to exactly 100%.',
      path: ['components'],
    },
  );

export type CreateSchemeInput = z.infer<typeof createSchemeSchema>;

export const attachSchemeSchema = z
  .object({
    assessmentSchemeId: uuid,
    gradingScaleId: uuid,
  })
  .strict();

export type AttachSchemeInput = z.infer<typeof attachSchemeSchema>;
