/**
 * Turns every thrown error into an RFC 9457 problem document (API §3.3).
 *
 * This is the last line between an internal failure and the user's screen.
 * Nothing that is not explicitly shaped for a user gets out: an unrecognised
 * error becomes a generic INTERNAL_ERROR, with the real cause logged
 * server-side against the request id.
 */

import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { PROBLEM_STATUS, PROBLEM_TITLE, type ProblemCode, type ProblemDocument } from '@sms/shared';
import type { Request, Response } from 'express';
import { ProblemException } from '../problem';

const PROBLEM_BASE_URI = 'https://api.school.edu.gh/problems';

/** Maps a bare HTTP status to the closest problem code. */
function codeForStatus(status: number): ProblemCode {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'VALIDATION_FAILED';
    case HttpStatus.UNAUTHORIZED:
      return 'NOT_AUTHENTICATED';
    case HttpStatus.FORBIDDEN:
      return 'PERMISSION_DENIED';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'DUPLICATE_RESOURCE';
    case HttpStatus.GONE:
      return 'GONE';
    case HttpStatus.PAYLOAD_TOO_LARGE:
      return 'FILE_TOO_LARGE';
    case HttpStatus.UNSUPPORTED_MEDIA_TYPE:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return 'UNPROCESSABLE';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    case HttpStatus.SERVICE_UNAVAILABLE:
      return 'DEPENDENCY_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'UNPROCESSABLE';
  }
}

@Catch()
export class ProblemExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const requestId = (request.headers['x-request-id'] as string | undefined) ?? undefined;

    const problem = this.toProblem(exception, request, requestId);

    // 5xx means we broke something: log the real error with its stack.
    // 4xx is the caller's side of the contract and is logged thinly.
    if (problem.status >= 500) {
      this.logger.error(
        { requestId, path: request.url, code: problem.code, err: exception },
        'Unhandled error while serving request',
      );
    } else {
      this.logger.debug({ requestId, path: request.url, code: problem.code }, problem.detail);
    }

    response.status(problem.status).type('application/problem+json').json(problem);
  }

  private toProblem(exception: unknown, request: Request, requestId?: string): ProblemDocument {
    const base = { instance: request.url, requestId };

    if (exception instanceof ProblemException) {
      return {
        type: `${PROBLEM_BASE_URI}/${exception.code.toLowerCase().replace(/_/g, '-')}`,
        title: exception.title,
        status: exception.getStatus(),
        detail: exception.detail,
        code: exception.code,
        ...(exception.errors ? { errors: exception.errors } : {}),
        ...(exception.conflicts ? { conflicts: exception.conflicts } : {}),
        ...base,
      };
    }

    if (exception instanceof ThrottlerException) {
      return this.simple('RATE_LIMITED', 'Too many attempts. Please wait a moment and try again.', base);
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = codeForStatus(status);
      // A Nest built-in (e.g. 404 from the router). Use its message only when
      // it is a plain string; never serialise an arbitrary object outward.
      const raw = exception.getResponse();
      const detail =
        typeof raw === 'string'
          ? raw
          : status >= 500
            ? 'Something went wrong on our side. Please try again.'
            : exception.message;
      return this.simple(code, detail, base, status);
    }

    // Anything unrecognised: say nothing specific. The cause is in the logs.
    return this.simple(
      'INTERNAL_ERROR',
      'Something went wrong on our side. Please try again, and contact support if it keeps happening.',
      base,
    );
  }

  private simple(
    code: ProblemCode,
    detail: string,
    base: { instance: string; requestId?: string },
    status = PROBLEM_STATUS[code],
  ): ProblemDocument {
    return {
      type: `${PROBLEM_BASE_URI}/${code.toLowerCase().replace(/_/g, '-')}`,
      title: PROBLEM_TITLE[code],
      status,
      detail,
      code,
      ...base,
    };
  }
}
