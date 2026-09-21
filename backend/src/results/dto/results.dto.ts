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

/**
 * A grading scale and its bands, created together.
 *
 * BANDS CARRY A LOWER BOUND ONLY, so gaps and overlaps in the middle are
 * impossible by construction. The one hole that construction cannot close is
 * at the bottom, and the database refuses to activate a scale without a band
 * at 0 — stated here too so the message names the problem.
 */
export const createGradingScaleSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    levelId: uuid.optional(),
    scaleType: z.enum(['GRADE_BANDS', 'GRADE_POINTS']),
    passMark: z.coerce.number().min(0).max(100),
    scoreDecimals: z.coerce.number().int().min(0).max(2).optional(),
    description: z.string().trim().max(500).optional(),
    /**
     * The scale this one replaces. Supplying it RETIRES the old scale and
     * numbers this one as the next version — the only sanctioned way to change
     * how scores become grades, because everything already graded keeps
     * pointing at the scale it was graded on.
     */
    supersedesId: uuid.optional(),
    bands: z
      .array(
        z
          .object({
            minScore: z.coerce.number().min(0).max(100),
            gradeLabel: z.string().trim().min(1).max(10),
            gradePoint: z.coerce.number().min(0).max(5).optional(),
            interpretation: z.string().trim().max(80).optional(),
            isPass: z.boolean(),
          })
          .strict(),
      )
      .min(2)
      .max(20),
  })
  .strict()
  .refine((v) => v.bands.some((b) => b.minScore === 0), {
    message:
      'One band must start at 0, otherwise a pupil scoring below the lowest band gets no grade at all.',
    path: ['bands'],
  })
  .refine((v) => new Set(v.bands.map((b) => b.minScore)).size === v.bands.length, {
    message: 'Two bands start at the same score.',
    path: ['bands'],
  })
  .refine((v) => new Set(v.bands.map((b) => b.gradeLabel)).size === v.bands.length, {
    message: 'Two bands share the same grade label.',
    path: ['bands'],
  })
  .refine(
    (v) => v.scaleType !== 'GRADE_POINTS' || v.bands.every((b) => b.gradePoint !== undefined),
    {
      message:
        'Every band on a grade-point scale needs a grade point, or the GPA it produces will be silently low.',
      path: ['bands'],
    },
  );

export type CreateGradingScaleInput = z.infer<typeof createGradingScaleSchema>;
