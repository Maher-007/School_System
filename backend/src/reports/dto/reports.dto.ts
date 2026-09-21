/**
 * Terminal report request shapes — 02-api-surface.md §13.
 */

import { z } from 'zod';

const uuid = z.string().uuid('That is not a valid identifier.');

export const buildBatchSchema = z
  .object({
    academicPeriodId: uuid,
    classGroupId: uuid,
  })
  .strict();

export type BuildBatchInput = z.infer<typeof buildBatchSchema>;

export const signOffSchema = z
  .object({
    signerRole: z.enum([
      'CLASS_TEACHER',
      'HEAD_OF_DEPARTMENT',
      'HEAD_OF_SCHOOL',
      'DEAN',
      'REGISTRAR',
    ]),
    remark: z.string().trim().max(500).optional(),
  })
  .strict();

export type SignOffInput = z.infer<typeof signOffSchema>;
