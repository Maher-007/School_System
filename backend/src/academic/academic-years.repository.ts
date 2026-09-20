/**
 * Academic years — 01-database-schema.md §7.
 *
 * Years are INSTITUTION-WIDE. That matters for scoping: a level-scoped
 * administrator ("SHS Admin") manages their own level, but an academic year
 * spans every level at once, so changing one is not theirs to do. Writes are
 * therefore refused for anything narrower than institution scope rather than
 * silently applied across levels the caller does not own.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type AcademicYear } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateAcademicYearInput, ListAcademicYearsQuery } from './dto/academic-year.dto';

@Injectable()
export class AcademicYearsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    scope: AccessScope,
    query: ListAcademicYearsQuery,
  ): Promise<{ data: AcademicYear[]; total: number }> {
    // Reading the year list is harmless for any scope — a teacher needs to know
    // which year is current. Only writes are institution-scoped.
    void scope;

    const where: Prisma.AcademicYearWhereInput = query.status ? { status: query.status } : {};

    const [data, total] = await this.prisma.$transaction([
      this.prisma.academicYear.findMany({
        where,
        orderBy: { startDate: 'desc' },
        skip: (query.page - 1) * query.perPage,
        take: query.perPage,
      }),
      this.prisma.academicYear.count({ where }),
    ]);

    return { data, total };
  }

  async create(scope: AccessScope, input: CreateAcademicYearInput): Promise<AcademicYear> {
    this.requireInstitutionScope(scope);

    try {
      return await this.prisma.academicYear.create({
        data: {
          name: input.name,
          startDate: new Date(input.startDate),
          endDate: new Date(input.endDate),
          status: 'PLANNING',
        },
      });
    } catch (error) {
      throw this.translate(error, input);
    }
  }

  /**
   * Makes one year current, clearing whichever held it.
   *
   * Both statements run in one transaction because the database permits only
   * one current year (a partial unique index). Clearing and setting separately
   * would leave a window with none, and two administrators racing would leave
   * two — after which every "which year does this belong to" default would
   * depend on row order.
   */
  async setCurrent(scope: AccessScope, id: string): Promise<AcademicYear> {
    this.requireInstitutionScope(scope);

    const year = await this.prisma.academicYear.findUnique({ where: { id } });
    if (!year) throw ProblemException.notFound('That academic year');

    if (year.status === 'CLOSED') {
      throw new ProblemException(
        'STATE_INVALID',
        'That academic year is closed. Reopen it before making it the current year.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.academicYear.updateMany({
        where: { isCurrent: true, NOT: { id } },
        data: { isCurrent: false },
      });

      return tx.academicYear.update({
        where: { id },
        data: { isCurrent: true, status: 'ACTIVE' },
      });
    });
  }

  async findCurrent(): Promise<AcademicYear | null> {
    return this.prisma.academicYear.findFirst({ where: { isCurrent: true } });
  }

  private requireInstitutionScope(scope: AccessScope): void {
    if (scope.scopeType !== 'INSTITUTION') {
      throw new ProblemException(
        'OUT_OF_SCOPE',
        'Academic years cover the whole institution, so they can only be changed by an institution-wide administrator.',
      );
    }
  }

  /**
   * Turns database constraint violations into answers a person can act on.
   *
   * These constraints exist precisely because the application cannot be
   * trusted to be the only guard, so the errors they raise are expected
   * outcomes rather than crashes, and deserve real messages.
   */
  private translate(error: unknown, input: CreateAcademicYearInput): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ProblemException(
        'DUPLICATE_RESOURCE',
        `An academic year named ${input.name} already exists.`,
      );
    }

    // The exclusion constraint has no Prisma error code; it surfaces raw.
    const message = error instanceof Error ? error.message : '';
    if (message.includes('academic_years_no_overlap')) {
      return new ProblemException(
        'DUPLICATE_RESOURCE',
        'Those dates overlap an existing academic year. Academic years cannot run at the same time.',
      );
    }
    if (message.includes('academic_years_dates_ordered')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'The end date must come after the start date.',
      );
    }

    return error;
  }
}
