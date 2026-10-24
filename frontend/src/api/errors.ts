/**
 * Every failure the API returns, as one type.
 *
 * The API answers every error in the same RFC 9457 shape (problem+json): a
 * stable `code` to branch on, a `detail` written to be shown to the person,
 * field-level `errors` for forms, and a `requestId` that support can find in
 * the logs. Screens show `detail` as it comes and quote the reference.
 */

export interface FieldError {
  field: string;
  message: string;
}

interface Problem {
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  requestId?: string;
  errors?: FieldError[];
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly requestId: string | undefined;
  readonly fieldErrors: FieldError[];

  constructor(status: number, problem: Problem, requestId?: string) {
    super(problem.detail ?? 'Something went wrong. Please try again.');
    this.name = 'ApiError';
    this.status = status;
    this.code = problem.code ?? (status === 0 ? 'NETWORK' : 'UNKNOWN');
    this.title = problem.title ?? 'Something went wrong';
    this.requestId = problem.requestId ?? requestId;
    this.fieldErrors = Array.isArray(problem.errors) ? problem.errors : [];
  }

  /** Builds the error from a failed response and whatever body it carried. */
  static fromResponse(response: Response, body: unknown): ApiError {
    const problem: Problem = isProblem(body) ? body : {};
    if (!problem.detail) {
      problem.detail =
        response.status >= 500
          ? 'Something went wrong on our side. Please try again.'
          : 'That request could not be completed.';
    }
    return new ApiError(
      response.status,
      problem,
      response.headers.get('x-request-id') ?? undefined,
    );
  }

  /** The server could not be reached at all: offline, or the API is down. */
  static network(): ApiError {
    return new ApiError(0, {
      code: 'NETWORK',
      title: 'Cannot reach the server',
      detail: 'The school server could not be reached. Check your connection and try again.',
    });
  }

  /** The message for one form field, if the server named it. */
  fieldError(field: string): string | undefined {
    return this.fieldErrors.find((e) => e.field === field)?.message;
  }
}

function isProblem(value: unknown): value is Problem {
  return typeof value === 'object' && value !== null && ('detail' in value || 'code' in value);
}
