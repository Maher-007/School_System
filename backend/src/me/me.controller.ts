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
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { AuthenticatedOnly } from '../auth/permissions.decorator';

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
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @AuthenticatedOnly()
  async me(@Req() request: AuthenticatedRequest): Promise<MeResponse> {
    const user = await this.prisma.user.findFirst({
      where: { id: request.auth.userId, deletedAt: null },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        preferredName: true,
        email: true,
        mobileE164: true,
        status: true,
        mfaEnabled: true,
        preferences: { select: { theme: true, language: true, timezone: true } },
        roleAssignments: {
          where: {
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          select: {
            id: true,
            scopeType: true,
            role: { select: { key: true, baseRole: true } },
          },
        },
      },
    });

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
}

/**
 * "Good morning" / "Good afternoon" / "Good evening" in the user's own
 * timezone, not the server's. A parent in Accra should not be wished good
 * evening because the container runs in UTC.
 */
export function greetingFor(now: Date, timezone: string): string {
  let hour: number;

  try {
    hour = Number(
      new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: timezone }).format(
        now,
      ),
    );
  } catch {
    // An unknown timezone should not break the dashboard.
    hour = now.getUTCHours();
  }

  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
