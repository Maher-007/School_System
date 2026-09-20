/**
 * Step 3 of the guard chain — 02-api-surface.md §4.2.1, §4.2.2.
 *
 * Checks the route's declared permission against the RBAC matrix, enforces the
 * 2FA policies, and builds the `AccessScope` that the repository layer requires.
 *
 * FAILS CLOSED: a route with no `@RequirePermission` and no `@PublicWithinApp`
 * is denied here. The startup assertion should have caught it first — this is
 * the belt to that braces.
 */

import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ProblemException } from '../../common/problem';
import { PrismaService } from '../../prisma/prisma.service';
import type { AccessScope } from '../access-scope';
import type { AuthenticatedRequest } from '../auth-request';
import {
  AUTHENTICATED_METADATA,
  PERMISSION_METADATA,
  PUBLIC_METADATA,
  STEP_UP_METADATA,
  type RequiredPermission,
} from '../permissions.decorator';

/**
 * How recently a step-up challenge must have been passed.
 *
 * Decision E3 recommended 10 minutes: long enough to approve a batch of refunds
 * without re-challenging on each, short enough that an unattended desk is not an
 * open door. Moves to the `settings` table when §7 lands.
 */
const STEP_UP_WINDOW_MS = 10 * 60 * 1000;

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const controller = context.getClass();

    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_METADATA, [handler, controller]) === true) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    // Authenticated but permission-free (GET /me). The earlier guards have
    // already established who is calling; only the permission check is
    // skipped. The scope is still SELF, so a handler that reaches for data is
    // confined to the caller's own records rather than being unscoped.
    if (
      this.reflector.getAllAndOverride<boolean>(AUTHENTICATED_METADATA, [handler, controller]) ===
      true
    ) {
      request.scope = this.buildScope(request, 'SELF');
      return true;
    }

    const required = this.reflector.getAllAndOverride<RequiredPermission>(PERMISSION_METADATA, [
      handler,
      controller,
    ]);

    if (!required) {
      throw ProblemException.permissionDenied('use this endpoint');
    }

    const grant = await this.prisma.rolePermission.findFirst({
      where: { roleId: request.role.roleId, permission: { code: required.code } },
      select: {
        accessCondition: true,
        permission: { select: { code: true, isFinancial: true, requiresStepUp: true } },
      },
    });

    if (!grant) {
      // The audit row with outcome = 'DENIED' is written here once the audit
      // module (schema §23) lands — a 403 is a security event, not just a
      // response, and it feeds the privilege-escalation alert.
      throw ProblemException.permissionDenied('perform this action');
    }

    // Financial permissions require an enrolled second factor, whatever the
    // role's own policy says (brief §17A).
    if (grant.permission.isFinancial) {
      const user = await this.prisma.user.findUnique({
        where: { id: request.auth.userId },
        select: { mfaEnabled: true },
      });

      if (!user?.mfaEnabled) {
        throw new ProblemException(
          'MFA_ENROLMENT_REQUIRED',
          'Set up two-factor authentication before using financial features. You can do this in Security settings.',
        );
      }
    }

    const needsStepUp =
      grant.permission.requiresStepUp ||
      this.reflector.getAllAndOverride<boolean>(STEP_UP_METADATA, [handler, controller]) === true;

    if (needsStepUp && !this.hasFreshStepUp(request)) {
      throw ProblemException.stepUpRequired();
    }

    request.scope = this.buildScope(request, grant.accessCondition);
    return true;
  }

  private hasFreshStepUp(request: AuthenticatedRequest): boolean {
    const verifiedAt = request.auth.stepUpVerifiedAt;
    if (!verifiedAt) return false;
    return Date.now() - verifiedAt.getTime() <= STEP_UP_WINDOW_MS;
  }

  private buildScope(
    request: AuthenticatedRequest,
    condition: AccessScope['condition'],
  ): AccessScope {
    return {
      userId: request.auth.userId,
      baseRole: request.role.baseRole,
      condition,
      scopeType: request.role.scopeType,
      scopeId: request.role.scopeId,

      // These resolve from `student_guardians` and `course_offering_teachers`,
      // which arrive with schema §6 and §7. Until then they are empty, which
      // fails CLOSED: an empty list must yield no rows, never all rows
      // (see the note in access-scope.ts). They will be cached in Redis per
      // session and invalidated on writes to those tables (schema §28).
      linkedStudentIds: [],
      assignedOfferingIds: [],
      classTeacherOfClassGroupIds: [],
    };
  }
}
