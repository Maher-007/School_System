/**
 * The application's error type (02-api-surface.md §3.3).
 *
 * Throwing a ProblemException is the only sanctioned way to fail a request.
 * It forces the two things the API contract requires at the throw site:
 * a machine-readable `code`, and a `detail` written for the person who will
 * read it on screen.
 */

import { HttpException } from '@nestjs/common';
import {
  PROBLEM_STATUS,
  PROBLEM_TITLE,
  type ProblemCode,
  type ProblemFieldError,
  type SchedulingConflict,
} from '@sms/shared';

export interface ProblemOptions {
  /** Field-level failures, so a form can highlight the offending inputs. */
  errors?: ProblemFieldError[];
  /** Scheduling clashes, each carrying its own plain-language sentence. */
  conflicts?: SchedulingConflict[];
  /** Server-side only. Logged, never serialised into the response. */
  cause?: unknown;
}

export class ProblemException extends HttpException {
  readonly code: ProblemCode;
  readonly errors?: ProblemFieldError[];
  readonly conflicts?: SchedulingConflict[];

  /**
   * @param code   the stable code the client branches on
   * @param detail a sentence safe to show the user verbatim. It must never
   *               contain a stack frame, a SQL constraint name, an internal id,
   *               or another person's data.
   */
  constructor(code: ProblemCode, detail: string, options: ProblemOptions = {}) {
    super({ code, detail }, PROBLEM_STATUS[code], { cause: options.cause });
    this.code = code;
    this.errors = options.errors;
    this.conflicts = options.conflicts;
  }

  get title(): string {
    return PROBLEM_TITLE[this.code];
  }

  get detail(): string {
    const response = this.getResponse() as { detail: string };
    return response.detail;
  }

  // ── Shorthands for the cases used most often ──────────────────────────────

  /**
   * A row that is absent, or that the caller is not entitled to see.
   *
   * Deliberately the same response either way: a 403 would confirm the row
   * exists, which over enough requests enumerates real admission numbers
   * (API §4.2.3).
   */
  static notFound(what = 'That record'): ProblemException {
    return new ProblemException('NOT_FOUND', `${what} could not be found.`);
  }

  static permissionDenied(action = 'perform this action'): ProblemException {
    return new ProblemException(
      'PERMISSION_DENIED',
      `You do not have permission to ${action}. If you think this is wrong, contact an administrator.`,
    );
  }

  static stepUpRequired(): ProblemException {
    return new ProblemException(
      'STEP_UP_REQUIRED',
      'Please confirm your identity to continue. This action needs a fresh two-factor check.',
    );
  }

  static versionConflict(what = 'This record'): ProblemException {
    return new ProblemException(
      'VERSION_CONFLICT',
      `${what} was changed by someone else while you were editing. Reload to see the current version, then apply your change again.`,
    );
  }

  static validation(errors: ProblemFieldError[]): ProblemException {
    return new ProblemException('VALIDATION_FAILED', 'Please check the highlighted fields and try again.', {
      errors,
    });
  }
}
