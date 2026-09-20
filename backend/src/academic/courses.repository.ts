/**
 * The course catalogue — 01-database-schema.md §7.
 *
 * Courses belong to a level, so the same cross-level boundary applies as for
 * periods: a level-scoped administrator manages their own level's catalogue
 * and is refused another's.
 *
 * Credit hours are required exactly when the level runs semesters. The
 * database enforces that as an equivalence CHECK; this layer checks it first
 * so the caller gets a sentence explaining which way they got it wrong.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type Course } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateCourseInput, ListCoursesQuery, UpdateCourseInput } from './dto/course.dto';

@Injectable()
export class CoursesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    scope: AccessScope,
    query: ListCoursesQuery,
  ): Promise<{ data: Course[]; total: number }> {
    const where: Prisma.CourseWhereInput = {
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: 'insensitive' } },
              { code: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    // A level-scoped reader sees their own level whether or not they asked.
    if (scope.scopeType === 'LEVEL' && scope.scopeId) {
      where.levelId = scope.scopeId;
    } else if (query.levelId) {
      where.levelId = query.levelId;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.course.findMany({
        where,
        orderBy: [{ code: 'asc' }],
        skip: (query.page - 1) * query.perPage,
        take: query.perPage,
      }),
      this.prisma.course.count({ where }),
    ]);

    return { data, total };
  }

  async findOne(scope: AccessScope, id: string): Promise<Course> {
    const course = await this.prisma.course.findUnique({ where: { id } });
    // NOT_FOUND rather than FORBIDDEN for a course outside the caller's level:
    // the response must not confirm that it exists (API §4.2.3).
    if (!course || !this.canReachLevel(scope, course.levelId)) {
      throw ProblemException.notFound('That course');
    }
    return course;
  }

  async create(scope: AccessScope, input: CreateCourseInput): Promise<Course> {
    this.requireLevelAccess(scope, input.levelId);

    const level = await this.prisma.level.findUnique({
      where: { id: input.levelId },
      select: { id: true, periodType: true, isActive: true },
    });

    if (!level) throw ProblemException.notFound('That level');
    if (!level.isActive) {
      throw new ProblemException('STATE_INVALID', 'That level is no longer active.');
    }

    this.assertCreditHoursMatchLevel(level.periodType, input.creditHours);

    try {
      return await this.prisma.course.create({
        data: {
          levelId: level.id,
          periodType: level.periodType,
          departmentId: input.departmentId ?? null,
          code: input.code,
          name: input.name,
          shortName: input.shortName ?? null,
          description: input.description ?? null,
          isCore: input.isCore,
          defaultCreditHours: input.creditHours ?? null,
          defaultPeriodsPerWeek: input.periodsPerWeek,
          defaultSessionLength: input.sessionLength,
          requiredRoomType: input.requiredRoomType ?? null,
        },
      });
    } catch (error) {
      throw this.translate(error, input.code);
    }
  }

  async update(scope: AccessScope, id: string, input: UpdateCourseInput): Promise<Course> {
    const course = await this.findOne(scope, id);
    this.requireLevelAccess(scope, course.levelId);

    if (input.creditHours !== undefined) {
      this.assertCreditHoursMatchLevel(course.periodType, input.creditHours);
    }

    try {
      return await this.prisma.course.update({
        where: { id },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.shortName === undefined ? {} : { shortName: input.shortName }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.isCore === undefined ? {} : { isCore: input.isCore }),
          ...(input.creditHours === undefined ? {} : { defaultCreditHours: input.creditHours }),
          ...(input.periodsPerWeek === undefined
            ? {}
            : { defaultPeriodsPerWeek: input.periodsPerWeek }),
          ...(input.sessionLength === undefined
            ? {}
            : { defaultSessionLength: input.sessionLength }),
          ...(input.requiredRoomType === undefined
            ? {}
            : { requiredRoomType: input.requiredRoomType }),
          ...(input.isActive === undefined ? {} : { isActive: input.isActive }),
        },
      });
    } catch (error) {
      throw this.translate(error, course.code);
    }
  }

  /**
   * The rule from schema §3.1, stated in a sentence rather than left to a
   * constraint violation. The CHECK remains, and catches anything that
   * reaches the database another way.
   */
  private assertCreditHoursMatchLevel(
    periodType: 'TERM' | 'SEMESTER',
    creditHours: number | undefined,
  ): void {
    if (periodType === 'SEMESTER' && creditHours === undefined) {
      throw new ProblemException(
        'VALIDATION_FAILED',
        'This level runs semesters, so the course needs credit hours — they determine its weight in the GPA.',
      );
    }

    if (periodType === 'TERM' && creditHours !== undefined) {
      throw new ProblemException(
        'VALIDATION_FAILED',
        'This level runs terms, which do not use credit hours. Set periods per week instead.',
      );
    }
  }

  private canReachLevel(scope: AccessScope, levelId: string): boolean {
    if (scope.scopeType === 'INSTITUTION') return true;
    return scope.scopeType === 'LEVEL' && scope.scopeId === levelId;
  }

  private requireLevelAccess(scope: AccessScope, levelId: string): void {
    if (this.canReachLevel(scope, levelId)) return;
    throw new ProblemException(
      'OUT_OF_SCOPE',
      'That level is outside the part of the institution you administer.',
    );
  }

  private translate(error: unknown, code: string): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return new ProblemException(
        'DUPLICATE_RESOURCE',
        `A course with the code ${code} already exists for this level.`,
      );
    }

    const message = error instanceof Error ? error.message : '';
    if (message.includes('courses_credit_hours_match_period_type')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'Credit hours are required for semester levels and not used by term levels.',
      );
    }
    if (message.includes('belongs to a different level')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'That department belongs to a different level.',
      );
    }

    return error;
  }
}
