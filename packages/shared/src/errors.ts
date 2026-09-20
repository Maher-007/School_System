/**
 * The error contract from 02-api-surface.md §3.3.
 *
 * Responses are RFC 9457 `application/problem+json`. `code` is what the client
 * branches on; `detail` is written for the person reading it and is safe to show
 * verbatim in the UI. Neither ever carries a stack frame, a SQL constraint name,
 * an internal id, or another person's data.
 */

/** Machine-readable error codes. The client switches on these, never on `detail`. */
export const PROBLEM_CODES = [
  // 400
  'VALIDATION_FAILED',
  'MALFORMED_CURSOR',
  // 401
  'NOT_AUTHENTICATED',
  'TOKEN_EXPIRED',
  'SESSION_REVOKED',
  'BAD_CREDENTIALS',
  // 403
  'PERMISSION_DENIED',
  'OUT_OF_SCOPE',
  'STEP_UP_REQUIRED',
  'MFA_ENROLMENT_REQUIRED',
  'ACCOUNT_UNVERIFIED',
  // 404 — also returned for a row the caller may not see (API §4.2.3)
  'NOT_FOUND',
  // 409
  'VERSION_CONFLICT',
  'TIMETABLE_CONFLICT',
  'EXAM_CONFLICT',
  'SLOT_TAKEN',
  'DUPLICATE_RESOURCE',
  'STATE_INVALID',
  // 410
  'GONE',
  // 413 / 415
  'FILE_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  // 422
  'IDEMPOTENCY_KEY_REUSED',
  'UNPROCESSABLE',
  // 423
  'ACCOUNT_LOCKED',
  // 429
  'RATE_LIMITED',
  // 5xx
  'INTERNAL_ERROR',
  'DEPENDENCY_UNAVAILABLE',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** One field-level validation failure, so a form can highlight the right input. */
export interface ProblemFieldError {
  /** Dot/bracket path into the request body, e.g. `guardians[0].mobileE164`. */
  path: string;
  code: string;
  message: string;
}

/**
 * A scheduling clash, returned by the timetable and exam endpoints (API §4.4).
 * `message` is the plain-language sentence the UI shows directly.
 */
export interface SchedulingConflict {
  type:
    | 'TEACHER_DOUBLE_BOOKED'
    | 'ROOM_DOUBLE_BOOKED'
    | 'CLASS_DOUBLE_BOOKED'
    | 'ROOM_CAPACITY_EXCEEDED'
    | 'TEACHER_UNAVAILABLE'
    | 'OUTSIDE_BELL_SCHEDULE'
    | 'NON_INSTRUCTIONAL_DAY'
    | 'STUDENT_EXAM_CLASH'
    | 'INVIGILATOR_DOUBLE_BOOKED'
    | 'INVIGILATOR_ON_LEAVE'
    | 'EXAM_VENUE_CAPACITY_EXCEEDED';
  resource: { kind: 'TEACHER' | 'ROOM' | 'CLASS_GROUP' | 'STUDENT'; id: string; name: string };
  existing?: Record<string, unknown>;
  message: string;
}

/** The response body shape for every non-2xx response. */
export interface ProblemDocument {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  code: ProblemCode;
  requestId?: string;
  errors?: ProblemFieldError[];
  conflicts?: SchedulingConflict[];
}

/** Default HTTP status per code, so a thrown problem cannot disagree with itself. */
export const PROBLEM_STATUS: Record<ProblemCode, number> = {
  VALIDATION_FAILED: 400,
  MALFORMED_CURSOR: 400,
  NOT_AUTHENTICATED: 401,
  TOKEN_EXPIRED: 401,
  SESSION_REVOKED: 401,
  BAD_CREDENTIALS: 401,
  PERMISSION_DENIED: 403,
  OUT_OF_SCOPE: 403,
  STEP_UP_REQUIRED: 403,
  MFA_ENROLMENT_REQUIRED: 403,
  ACCOUNT_UNVERIFIED: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  TIMETABLE_CONFLICT: 409,
  EXAM_CONFLICT: 409,
  SLOT_TAKEN: 409,
  DUPLICATE_RESOURCE: 409,
  STATE_INVALID: 409,
  GONE: 410,
  FILE_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  IDEMPOTENCY_KEY_REUSED: 422,
  UNPROCESSABLE: 422,
  ACCOUNT_LOCKED: 423,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  DEPENDENCY_UNAVAILABLE: 503,
};

/** Short human heading per code. `detail` carries the specifics. */
export const PROBLEM_TITLE: Record<ProblemCode, string> = {
  VALIDATION_FAILED: 'Some details need fixing',
  MALFORMED_CURSOR: 'Invalid page reference',
  NOT_AUTHENTICATED: 'Please sign in',
  TOKEN_EXPIRED: 'Your session expired',
  SESSION_REVOKED: 'Your session has ended',
  BAD_CREDENTIALS: 'Sign-in failed',
  PERMISSION_DENIED: 'You do not have access',
  OUT_OF_SCOPE: 'Outside your area',
  STEP_UP_REQUIRED: 'Confirm it is you',
  MFA_ENROLMENT_REQUIRED: 'Two-factor authentication required',
  ACCOUNT_UNVERIFIED: 'Verify your account first',
  NOT_FOUND: 'Not found',
  VERSION_CONFLICT: 'Someone else changed this',
  TIMETABLE_CONFLICT: 'Timetable conflict',
  EXAM_CONFLICT: 'Examination conflict',
  SLOT_TAKEN: 'That time is no longer free',
  DUPLICATE_RESOURCE: 'This already exists',
  STATE_INVALID: 'That cannot be done right now',
  GONE: 'This link has expired',
  FILE_TOO_LARGE: 'File is too large',
  UNSUPPORTED_MEDIA_TYPE: 'File type not accepted',
  IDEMPOTENCY_KEY_REUSED: 'Duplicate request',
  UNPROCESSABLE: 'That request cannot be completed',
  ACCOUNT_LOCKED: 'Account temporarily locked',
  RATE_LIMITED: 'Too many attempts',
  INTERNAL_ERROR: 'Something went wrong',
  DEPENDENCY_UNAVAILABLE: 'Service temporarily unavailable',
};
