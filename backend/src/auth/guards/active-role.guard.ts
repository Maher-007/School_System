/**
 * Step 2 of the guard chain — 02-api-surface.md §4.2.1.
 *
 * Resolves which role assignment the caller is acting under. A person may hold
 * several (a teacher who is also a parent), so the dashboard context is
 * explicit rather than inferred: the `X-Active-Role` header wins, falling back
 * to the session's stored context, then to a sole assignment.
 *
 * A revoked or expired assignment is rejected here, which is what makes
 * removing someone's admin role take effect on their very next request rather
 * than whenever their token happens to expire.
 */

import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ProblemException } from '../../common/problem';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedRequest } from '../auth-request';
import { PUBLIC_METADATA } from '../permissions.decorator';

@Injectable()
export class ActiveRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic =
      this.reflector.getAllAndOverride<boolean>(PUBLIC_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const requested = headerValue(request.headers['x-active-role']);

    const assignments = await this.prisma.userRoleAssignment.findMany({
      where: {
        userId: request.auth.userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: {
        id: true,
        roleId: true,
        scopeType: true,
        scopeId: true,
        role: { select: { key: true, baseRole: true, requiresMfa: true, isActive: true } },
      },
    });

    const usable = assignments.filter((a) => a.role.isActive);

    if (usable.length === 0) {
      throw new ProblemException(
        'PERMISSION_DENIED',
        'Your account has no active role yet. An administrator needs to assign one before you can continue.',
      );
    }

    const chosen = requested
      ? usable.find((a) => a.id === requested)
      : (usable.find((a) => a.id === request.auth.sessionActiveRoleAssignmentId) ?? usable[0]);

    if (!chosen) {
      // The header named an assignment that is not theirs, or is revoked.
      throw ProblemException.permissionDenied('act in that role');
    }

    request.role = {
      assignmentId: chosen.id,
      roleId: chosen.roleId,
      roleKey: chosen.role.key,
      baseRole: chosen.role.baseRole,
      scopeType: chosen.scopeType,
      scopeId: chosen.scopeId,
      requiresMfa: chosen.role.requiresMfa,
    };

    return true;
  }
}

function headerValue(raw: string | string[] | undefined): string | null {
  if (Array.isArray(raw)) return raw[0] ?? null;
  return raw ?? null;
}
