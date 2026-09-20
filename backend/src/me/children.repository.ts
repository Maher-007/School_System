/**
 * A parent's own children — the first repository governed by LINKED_CHILD.
 *
 * This is the narrowest and most important scope in the system. Everything a
 * parent ever sees about a child is reached through the same list of ids, so
 * this method is the single place that must not be wrong.
 *
 * Two safeguards, both deliberate:
 *
 *   1. The id list comes from `scope.linkedStudentIds`, resolved by the guard
 *      from ACTIVE guardian links. It is never taken from a parameter, a path
 *      segment or a request body, so there is no shape of this call that reads
 *      another family's child.
 *   2. An empty list returns NOTHING rather than everything. That is the
 *      failure direction that matters: a parent with no links sees no children,
 *      not every child in the school.
 */

import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { TokenService } from '../auth/token.service';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';

const CHILD_SELECT = {
  id: true,
  admissionNumber: true,
  status: true,
  boardingStatus: true,
  user: { select: { firstName: true, lastName: true, preferredName: true, photoFileId: true } },
  level: { select: { code: true, name: true } },
  programme: { select: { code: true, name: true } },
} satisfies Prisma.StudentSelect;

export interface ChildSummary {
  /** An opaque, signed reference (E1). Parents never receive raw UUIDs. */
  ref: string;
  firstName: string;
  lastName: string;
  displayName: string;
  admissionNumber: string;
  status: string;
  boardingStatus: string;
  level: { code: string; name: string };
  programme: { code: string; name: string } | null;
}

@Injectable()
export class ChildrenRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async findLinkedChildren(scope: AccessScope): Promise<ChildSummary[]> {
    // Defence in depth: the route declares LINKED_CHILD, but a future edit
    // could point a differently-scoped route here by mistake.
    if (scope.condition !== 'LINKED_CHILD') {
      throw ProblemException.permissionDenied('view linked children');
    }

    if (scope.linkedStudentIds.length === 0) return [];

    const students = await this.prisma.student.findMany({
      where: { id: { in: [...scope.linkedStudentIds] }, deletedAt: null },
      select: CHILD_SELECT,
      orderBy: { admissionNumber: 'asc' },
    });

    return students.map((student) => ({
      ref: this.tokens.encodeRef('student', student.id),
      firstName: student.user.firstName,
      lastName: student.user.lastName,
      displayName: student.user.preferredName ?? student.user.firstName,
      admissionNumber: student.admissionNumber,
      status: student.status,
      boardingStatus: student.boardingStatus,
      level: student.level,
      programme: student.programme,
    }));
  }

  /**
   * Resolves one child by opaque reference, for the per-child routes to come.
   *
   * Decoding proves the reference was minted by us; membership of
   * `linkedStudentIds` proves this caller may read it. Both are required —
   * a valid reference to someone else's child must still be refused, and it
   * returns NOT_FOUND rather than FORBIDDEN so the response cannot be used to
   * confirm that a child exists (API §4.2.3).
   */
  async findOwnChild(scope: AccessScope, ref: string): Promise<ChildSummary | null> {
    const studentId = this.tokens.decodeRef('student', ref);
    if (!studentId) return null;
    if (!scope.linkedStudentIds.includes(studentId)) return null;

    const children = await this.findLinkedChildren(scope);
    return children.find((child) => child.ref === ref) ?? null;
  }
}
