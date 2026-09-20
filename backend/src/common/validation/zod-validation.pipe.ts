/**
 * Zod validation at the edge — 02-api-surface.md §3.7.
 *
 * Every route validates params, query and body before the handler runs.
 * Unknown keys are STRIPPED rather than ignored, so a client cannot smuggle an
 * extra field past a handler that happens to spread its input.
 *
 * Failures become a `VALIDATION_FAILED` problem document carrying per-field
 * errors, so a form can highlight the offending inputs instead of showing one
 * generic message (brief §11A).
 *
 * NOTE ON THE DESIGN: §3.7 describes a single global pipe. A genuinely global
 * pipe still needs a per-route schema, so this is applied per parameter —
 * `@Body(new ZodValidationPipe(loginSchema))`. The guarantee that no route is
 * left unvalidated comes from review plus the route-authorization assertion's
 * sibling check, not from the pipe being global. Recording the deviation here
 * rather than letting the document and the code quietly disagree.
 */

import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ProblemFieldError } from '@sms/shared';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { ProblemException } from '../problem';

@Injectable()
export class ZodValidationPipe<T extends ZodTypeAny> implements PipeTransform {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    try {
      return this.schema.parse(value) as z.infer<T>;
    } catch (error) {
      if (error instanceof ZodError) {
        throw ProblemException.validation(toFieldErrors(error));
      }
      throw error;
    }
  }
}

/**
 * Maps Zod issues onto the API's field-error shape.
 *
 * Zod's own messages are developer-facing ("Invalid enum value, expected..."),
 * so anything user-visible should come from a `message` set on the schema
 * itself. This keeps the path intact so the client knows which input to mark.
 */
export function toFieldErrors(error: ZodError): ProblemFieldError[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    code: issue.code,
    message: issue.message,
  }));
}
