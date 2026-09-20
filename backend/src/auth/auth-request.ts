/**
 * What the guard chain attaches to a request (02-api-surface.md §4.2.1).
 *
 * These are populated in order by the guards, and nothing downstream may
 * reconstruct them from raw headers:
 *
 *   JwtAuthGuard      → `auth`   (token verified, session live)
 *   ActiveRoleGuard   → `role`   (assignment resolved and not revoked)
 *   ScopeInterceptor  → `scope`  (the mandatory WHERE clause, §4.2.2)
 */

import type { AccessCondition, BaseRole, ScopeType } from '@prisma/client';
import type { Request } from 'express';
import type { AccessScope } from './access-scope';

export interface RequestAuth {
  userId: string;
  sessionId: string;
  baseRole: BaseRole;
  /** From `auth_sessions.mfa_verified_at`. */
  mfaVerifiedAt: Date | null;
  /**
   * The session's stored dashboard context, used by ActiveRoleGuard when the
   * request sends no `X-Active-Role` header (API §3.11).
   */
  sessionActiveRoleAssignmentId: string | null;
  /**
   * From `auth_sessions.step_up_verified_at`. A route marked step-up compares
   * this against `security.stepUpMinutes` and 403s with STEP_UP_REQUIRED if stale.
   */
  stepUpVerifiedAt: Date | null;
}

export interface RequestRole {
  assignmentId: string;
  roleId: string;
  roleKey: string;
  baseRole: BaseRole;
  scopeType: ScopeType;
  scopeId: string | null;
  requiresMfa: boolean;
}

/**
 * A request that has passed the guard chain.
 *
 * `scope` is optional at the type level only because the interceptor populates
 * it after the guards; any handler reading data must have it, and the
 * repository layer will not accept a call without one.
 */
export interface AuthenticatedRequest extends Request {
  auth: RequestAuth;
  role: RequestRole;
  scope?: AccessScope;
  /** Correlates logs, the audit trail and the problem document (§3.11). */
  requestId?: string;
}

/** The granted permission resolved for the current route, for audit logging. */
export interface ResolvedGrant {
  permissionCode: string;
  condition: AccessCondition;
  requiresStepUp: boolean;
  isFinancial: boolean;
}
