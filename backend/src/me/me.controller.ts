/**
 * The signed-in user's own profile — 02-api-surface.md §5.2.
 *
 * This is the payload every dashboard shell renders from: who you are, which
 * roles you hold, which one you are currently acting under, and a time-aware
 * greeting (brief §16C).
 *
 * It is the first route in the system that is authenticated without requiring
 * a permission, which is why `@AuthenticatedOnly()` exists.
 */

import { Controller, Get, Req } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { AuthenticatedOnly, RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ChildrenRepository, type ChildSummary } from './children.repository';
import { MeRepository } from './me.repository';
import { greetingFor } from '../common/format/greeting';

export interface MeResponse {
  id: string;
  firstName: string;
  lastName: string;
  /** What the interface calls you: `preferredName` wins if set. */
  displayName: string;
  greeting: string;
  email: string | null;
  mobileE164: string | null;
  status: string;
  mfaEnabled: boolean;
  activeRole: {
    assignmentId: string;
    key: string;
    baseRole: string;
    scopeType: string;
    scopeId: string | null;
  };
  roles: Array<{ assignmentId: string; key: string; baseRole: string; scopeType: string }>;
  preferences: { theme: string; language: string; timezone: string } | null;
}

@Controller('me')
export class MeController {
  constructor(
    private readonly me: MeRepository,
    private readonly children: ChildrenRepository,
  ) {}

  @Get()
  @AuthenticatedOnly()
  async profile(@Req() request: AuthenticatedRequest): Promise<MeResponse> {
    // PermissionsGuard populates this with a SELF scope. Its absence means the
    // guard chain did not run, and reading unscoped would be worse than failing.
    if (!request.scope) {
      throw ProblemException.permissionDenied('view your profile');
    }

    const user = await this.me.findOwnProfile(request.scope);

    // The guard chain already proved this user exists; a miss here means the
    // account was deleted mid-request.
    if (!user) throw ProblemException.notFound('Your account');

    const displayName = user.preferredName ?? user.firstName;
    const timezone = user.preferences?.timezone ?? 'Africa/Accra';

    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName,
      greeting: `${greetingFor(new Date(), timezone)}, ${displayName}`,
      email: user.email,
      mobileE164: user.mobileE164,
      status: user.status,
      mfaEnabled: user.mfaEnabled,
      activeRole: {
        assignmentId: request.role.assignmentId,
        key: request.role.roleKey,
        baseRole: request.role.baseRole,
        scopeType: request.role.scopeType,
        scopeId: request.role.scopeId,
      },
      roles: user.roleAssignments.map((assignment) => ({
        assignmentId: assignment.id,
        key: assignment.role.key,
        baseRole: assignment.role.baseRole,
        scopeType: assignment.scopeType,
      })),
      preferences: user.preferences,
    };
  }

  /**
   * The parent's own children, and the child-switcher at the top of the
   * portal (brief §10A).
   *
   * Scoped by LINKED_CHILD, so the list comes from ACTIVE guardian links
   * resolved by the guard — never from anything the caller supplied.
   */
  @Get('children')
  @RequirePermission('students.read', 'LINKED_CHILD')
  async myChildren(@Req() request: AuthenticatedRequest): Promise<{ data: ChildSummary[] }> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('view your children');
    }
    return { data: await this.children.findLinkedChildren(request.scope) };
  }
}
