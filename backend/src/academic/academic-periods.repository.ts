/**
 * Academic periods — terms and semesters (01-database-schema.md §7, §3.1).
 *
 * SCOPING, and why it differs from academic years: a year spans the whole
 * institution, but a period belongs to one level. So a LEVEL-scoped
 * administrator — "SHS Admin" — manages their own level's terms and is refused
 * another level's. This is the isolation boundary this system actually has,
 * being single-institution by design (assumption A1).
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type AcademicPeriod } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateAcademicPeriodInput,
  ListAcademicPeriodsQuery,
  UpdatePeriodStatusInput,
} from './dto/academic-period.dto';

/** Forward-only. Reopening a closed period is an administrative act, not a flip. */
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  PLANNED: ['OPEN'],
  OPEN: ['MARKS_ENTRY_CLOSED'],
  MARKS_ENTRY_CLOSED: ['CLOSED', 'OPEN'],
  CLOSED: [],
};

@Injectable()
export class AcademicPeriodsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(scope: AccessScope, query: ListAcademicPeriodsQuery): Promise<AcademicPeriod[]> {
    const where: Prisma.AcademicPeriodWhereInput = {
      ...(query.academicYearId ? { academicYearId: query.academicYearId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };

    // A level-scoped reader sees only their own level, whether or not they
    // asked for it. Narrowing here rather than trusting the query parameter is
    // the difference between a filter and a boundary.
    if (scope.scopeType === 'LEVEL' && scope.scopeId) {
      where.levelId = scope.scopeId;
    } else if (query.levelId) {
      where.levelId = query.levelId;
    }

    return this.prisma.academicPeriod.findMany({
      where,
      orderBy: [{ startDate: 'asc' }, { sequence: 'asc' }],
    });
  }

  async create(scope: AccessScope, input: CreateAcademicPeriodInput): Promise<AcademicPeriod> {
    this.requireLevelAccess(scope, input.levelId);

    // periodType is the LEVEL's, never the caller's. This is what makes the
    // composite foreign key a backstop rather than a routine error path.
    const level = await this.prisma.level.findUnique({
      where: { id: input.levelId },
      select: { id: true, periodType: true, isActive: true },
    });

    if (!level) throw ProblemException.notFound('That level');
    if (!level.isActive) {
      throw new ProblemException('STATE_INVALID', 'That level is no longer active.');
    }

    try {
      return await this.prisma.academicPeriod.create({
        data: {
          academicYearId: input.academicYearId,
          levelId: level.id,
          periodType: level.periodType,
          kind: input.kind,
          sequence: input.sequence,
          name: input.name,
          startDate: new Date(input.startDate),
          endDate: new Date(input.endDate),
          ...(input.marksEntryDeadline
            ? { marksEntryDeadline: new Date(input.marksEntryDeadline) }
            : {}),
          ...(input.nextPeriodStartsOn
            ? { nextPeriodStartsOn: new Date(input.nextPeriodStartsOn) }
            : {}),
        },
      });
    } catch (error) {
      throw this.translate(error);
    }
  }

  async setStatus(
    scope: AccessScope,
    id: string,
    input: UpdatePeriodStatusInput,
  ): Promise<AcademicPeriod> {
    const period = await this.prisma.academicPeriod.findUnique({ where: { id } });
    if (!period) throw ProblemException.notFound('That academic period');

    this.requireLevelAccess(scope, period.levelId);

    const allowed = ALLOWED_TRANSITIONS[period.status] ?? [];
    if (period.status !== input.status && !allowed.includes(input.status)) {
      throw new ProblemException(
        'STATE_INVALID',
        `A period cannot move from ${period.status} to ${input.status}.`,
      );
    }

    return this.prisma.academicPeriod.update({ where: { id }, data: { status: input.status } });
  }

  /**
   * The period containing today, for one level.
   *
   * DERIVED, never stored. A stored "is current" flag would need a scheduled
   * job to advance it and would be silently wrong the moment that job failed —
   * the same reasoning that keeps invoice "overdue" out of the database.
   */
  async findCurrent(scope: AccessScope, levelId: string): Promise<AcademicPeriod | null> {
    this.requireLevelAccess(scope, levelId);

    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);

    return this.prisma.academicPeriod.findFirst({
      where: { levelId, startDate: { lte: today }, endDate: { gte: today } },
      orderBy: { startDate: 'desc' },
    });
  }

  /**
   * An institution-wide administrator reaches every level. A level-scoped one
   * reaches exactly their own.
   */
  private requireLevelAccess(scope: AccessScope, levelId: string): void {
    if (scope.scopeType === 'INSTITUTION') return;
    if (scope.scopeType === 'LEVEL' && scope.scopeId === levelId) return;

    throw new ProblemException(
      'OUT_OF_SCOPE',
      'That level is outside the part of the institution you administer.',
    );
  }

  private translate(error: unknown): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return new ProblemException(
          'DUPLICATE_RESOURCE',
          'That level already has a period with this sequence number in this academic year.',
        );
      }
      if (error.code === 'P2003') {
        // The composite key fired. Reachable only if periodType were taken
        // from the caller, which it is not — so this is a genuine backstop.
        return new ProblemException(
          'UNPROCESSABLE',
          'That academic year or level could not be found.',
        );
      }
    }

    const message = error instanceof Error ? error.message : '';
    if (message.includes('academic_periods_no_overlap_per_level')) {
      return new ProblemException(
        'DUPLICATE_RESOURCE',
        'Those dates overlap another period for this level. Two periods of the same level cannot run at once.',
      );
    }
    if (message.includes('falls outside academic year')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'Those dates fall outside the academic year this period belongs to.',
      );
    }
    if (message.includes('academic_periods_summer_is_semester_only')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'A summer session is only available for levels that run semesters.',
      );
    }

    return error;
  }
}
