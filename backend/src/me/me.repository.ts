/**
 * The signed-in user's own record.
 *
 * Exists to close a shortcut: MeController previously injected PrismaService
 * directly, which breaks the rule the whole authorization design rests on —
 * Prisma is reachable only from a `*.repository.ts`, and a repository method
 * touching a sensitive model takes an AccessScope it cannot be called without
 * (02-api-surface.md §4.2.2).
 *
 * One exception in the codebase is one more than the rule survives.
 */

import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AccessScope } from '../auth/access-scope';

const PROFILE_SELECT = {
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
} satisfies Prisma.UserSelect;

export type OwnProfile = Prisma.UserGetPayload<{ select: typeof PROFILE_SELECT }>;

@Injectable()
export class MeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The caller's own profile.
   *
   * The id comes from `scope.userId`, never from a parameter or the request
   * path, so there is no shape of this call that reads somebody else's record.
   */
  async findOwnProfile(scope: AccessScope): Promise<OwnProfile | null> {
    return this.prisma.user.findFirst({
      where: { id: scope.userId, deletedAt: null },
      select: PROFILE_SELECT,
    });
  }
}
