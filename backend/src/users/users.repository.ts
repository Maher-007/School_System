/**
 * The first repository, and the pattern every later one follows —
 * 02-api-surface.md §4.2.2.
 *
 * `scope` is a REQUIRED first argument and there is no overload without it.
 * That is the whole point: an unscoped query against a sensitive model should
 * be impossible to write by accident rather than merely discouraged. Prisma is
 * injected here and nowhere outside a `*.repository.ts` file.
 */

import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CursorService } from '../common/pagination/cursor.service';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { AccessScope } from '../auth/access-scope';

const CURSOR_SCOPE = 'users.list';

/** Deliberately narrow: no password hash, no token version, no lockout state. */
const USER_SUMMARY = {
  id: true,
  firstName: true,
  middleName: true,
  lastName: true,
  email: true,
  mobileE164: true,
  status: true,
  mfaEnabled: true,
  lastLoginAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export type UserSummary = Prisma.UserGetPayload<{ select: typeof USER_SUMMARY }>;

@Injectable()
export class UsersRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cursors: CursorService,
  ) {}

  async findMany(
    scope: AccessScope,
    options: { limit: number; cursor?: string | undefined },
  ): Promise<{ data: UserSummary[]; nextCursor: string | null; hasMore: boolean }> {
    const where = this.scopeToWhere(scope);

    // Fetch one extra row to decide `hasMore` without a second count query.
    const rows = await this.prisma.user.findMany({
      where: { ...where, ...this.cursorToWhere(options.cursor) },
      select: USER_SUMMARY,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: options.limit + 1,
    });

    const hasMore = rows.length > options.limit;
    const data = hasMore ? rows.slice(0, options.limit) : rows;
    const last = data[data.length - 1];

    return {
      data,
      hasMore,
      nextCursor:
        hasMore && last ? this.cursors.encode(CURSOR_SCOPE, [last.createdAt.toISOString(), last.id]) : null,
    };
  }

  /**
   * Turns the access condition into a mandatory WHERE clause.
   *
   * FAILS CLOSED for scopes it cannot yet express. A LEVEL- or
   * DEPARTMENT-scoped administrator must not receive every user in the
   * institution simply because the tables that would narrow them
   * (`staff_profiles`, `students`) arrive with schema §6. Returning everything
   * "for now" is exactly how a scoping bug ships.
   */
  private scopeToWhere(scope: AccessScope): Prisma.UserWhereInput {
    const base: Prisma.UserWhereInput = { deletedAt: null };

    switch (scope.condition) {
      case 'ANY_IN_SCOPE':
        if (scope.scopeType === 'INSTITUTION') return base;
        throw new ProblemException(
          'UNPROCESSABLE',
          'Listing users for a specific level or department is not available yet. An institution-wide administrator can do this today.',
        );

      case 'SELF':
        return { ...base, id: scope.userId };

      case 'LINKED_CHILD':
      case 'ASSIGNED':
        // Neither condition describes a meaningful set of *user accounts*
        // until the people module lands, so deny rather than guess.
        throw ProblemException.permissionDenied('list users');
    }
  }

  private cursorToWhere(cursor: string | undefined): Prisma.UserWhereInput {
    if (!cursor) return {};

    const [createdAt, id] = this.cursors.decode(CURSOR_SCOPE, cursor);
    if (!createdAt || !id) {
      throw new ProblemException('MALFORMED_CURSOR', 'That page reference is not valid.');
    }

    const at = new Date(createdAt);

    // Strict keyset continuation: everything ordered after (createdAt, id).
    return {
      OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: id } }],
    };
  }
}
