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
import { STEP_UP_WINDOW_MS } from '../step-up';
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
      request.scope = await this.buildScope(request, 'SELF');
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

    // The route declares the access condition it was written for. The matrix
    // decides which condition a role actually holds. When those disagree, the
    // handler would run against a scope it was never designed for — a route
    // written for LINKED_CHILD served under an ANY_IN_SCOPE grant is the
    // dangerous direction — so refuse rather than silently coerce.
    //
    // Discovered by an adversarial test: a TEACHER holds students.read under
    // ASSIGNED and reached a LINKED_CHILD route, where only the repository's
    // own defensive check stopped it. That is the second line of defence doing
    // the first line's job.
    if (grant.accessCondition !== required.condition) {
      throw ProblemException.permissionDenied('use this endpoint in your current role');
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

    request.scope = await this.buildScope(request, grant.accessCondition);
    return true;
  }

  /**
   * A parent's children, from ACTIVE guardian links only.
   *
   * A revoked or suspended link must stop granting access on the very next
   * request rather than whenever the access token happens to expire, which is
   * why status is filtered here and not merely at link-creation time.
   */
  private async resolveLinkedStudents(guardianUserId: string): Promise<string[]> {
    const links = await this.prisma.studentGuardian.findMany({
      where: { guardianUserId, status: 'ACTIVE', student: { deletedAt: null } },
      select: { studentId: true },
    });
    return links.map((link) => link.studentId);
  }

  /**
   * The offerings this teacher currently teaches.
   *
   * Live assignments only. A teacher handed a class over mid-term must lose
   * marks entry and attendance immediately, which is why unassigned_at is
   * filtered here rather than relied upon at write time.
   */
  private async resolveAssignedOfferings(teacherUserId: string): Promise<string[]> {
    const rows = await this.prisma.courseOfferingTeacher.findMany({
      where: { teacherUserId, unassignedAt: null },
      select: { courseOfferingId: true },
    });
    return rows.map((row) => row.courseOfferingId);
  }

  /**
   * Classes where this user is the form master.
   *
   * Separate from teaching assignments: a class teacher sees the whole class
   * and signs its reports without necessarily teaching every subject in it.
   */
  private async resolveClassTeacherGroups(userId: string): Promise<string[]> {
    const rows = await this.prisma.classGroup.findMany({
      where: { classTeacherUserId: userId },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  private hasFreshStepUp(request: AuthenticatedRequest): boolean {
    const verifiedAt = request.auth.stepUpVerifiedAt;
    if (!verifiedAt) return false;
    return Date.now() - verifiedAt.getTime() <= STEP_UP_WINDOW_MS;
  }

  private async buildScope(
    request: AuthenticatedRequest,
    condition: AccessScope['condition'],
  ): Promise<AccessScope> {
    // Resolved only for the condition that needs it. A parent request pays one
    // indexed lookup; nobody else pays anything.
    const linkedStudentIds =
      condition === 'LINKED_CHILD' ? await this.resolveLinkedStudents(request.auth.userId) : [];

    // ASSIGNED means "only what this teacher actually teaches". Both lists are
    // resolved from live rows only, so removing a teacher from a class takes
    // effect on their next request rather than at token expiry.
    const [assignedOfferingIds, classTeacherOfClassGroupIds] =
      condition === 'ASSIGNED'
        ? await Promise.all([
            this.resolveAssignedOfferings(request.auth.userId),
            this.resolveClassTeacherGroups(request.auth.userId),
          ])
        : [[], []];

    return {
      userId: request.auth.userId,
      baseRole: request.role.baseRole,
      condition,
      scopeType: request.role.scopeType,
      scopeId: request.role.scopeId,

      // Resolved above from `student_guardians` (ACTIVE links only). An empty
      // list yields NO rows rather than all rows — the failure direction that
      // matters (see the note in access-scope.ts). Redis caching per session,
      // invalidated on writes to that table, is still to come (schema §28).
      linkedStudentIds,
      assignedOfferingIds,
      classTeacherOfClassGroupIds,
    };
  }
}
