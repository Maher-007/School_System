/**
 * Class groups — 01-database-schema.md §7.
 *
 * The level is DERIVED from the year group, so a class cannot claim a level
 * its year group does not belong to. The composite foreign key remains as the
 * backstop for anything reaching the database another way.
 *
 * The class teacher is checked here and again by a trigger, because that column
 * carries real authority: the form master signs terminal reports, sees every
 * student in the class, and can message every parent in it at once.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type ClassGroup } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateClassGroupInput,
  ListClassGroupsQuery,
  UpdateClassGroupInput,
} from './dto/class-group.dto';

@Injectable()
export class ClassGroupsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    scope: AccessScope,
    query: ListClassGroupsQuery,
  ): Promise<{ data: ClassGroup[]; total: number }> {
    const where: Prisma.ClassGroupWhereInput = {
      ...(query.academicYearId ? { academicYearId: query.academicYearId } : {}),
      ...(query.yearGroupId ? { yearGroupId: query.yearGroupId } : {}),
      ...(query.classTeacherUserId ? { classTeacherUserId: query.classTeacherUserId } : {}),
    };

    if (scope.scopeType === 'LEVEL' && scope.scopeId) {
      where.levelId = scope.scopeId;
    } else if (query.levelId) {
      where.levelId = query.levelId;
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.classGroup.findMany({
        where,
        orderBy: [{ code: 'asc' }],
        skip: (query.page - 1) * query.perPage,
        take: query.perPage,
      }),
      this.prisma.classGroup.count({ where }),
    ]);

    return { data, total };
  }

  async findOne(scope: AccessScope, id: string): Promise<ClassGroup> {
    const group = await this.prisma.classGroup.findUnique({ where: { id } });
    if (!group || !this.canReachLevel(scope, group.levelId)) {
      throw ProblemException.notFound('That class');
    }
    return group;
  }

  async create(scope: AccessScope, input: CreateClassGroupInput): Promise<ClassGroup> {
    const yearGroup = await this.prisma.yearGroup.findUnique({
      where: { id: input.yearGroupId },
      select: { id: true, levelId: true },
    });

    if (!yearGroup) throw ProblemException.notFound('That year group');

    // The level comes from the year group, and access is checked against it.
    this.requireLevelAccess(scope, yearGroup.levelId);

    if (input.classTeacherUserId) {
      await this.assertIsStaff(input.classTeacherUserId);
    }

    try {
      return await this.prisma.classGroup.create({
        data: {
          academicYearId: input.academicYearId,
          levelId: yearGroup.levelId,
          yearGroupId: yearGroup.id,
          programmeId: input.programmeId ?? null,
          code: input.code,
          name: input.name,
          classTeacherUserId: input.classTeacherUserId ?? null,
          capacity: input.capacity ?? null,
        },
      });
    } catch (error) {
      throw this.translate(error, input.code);
    }
  }

  async update(
    scope: AccessScope,
    id: string,
    input: UpdateClassGroupInput,
  ): Promise<ClassGroup> {
    const group = await this.findOne(scope, id);
    this.requireLevelAccess(scope, group.levelId);

    if (input.classTeacherUserId) {
      await this.assertIsStaff(input.classTeacherUserId);
    }

    try {
      return await this.prisma.classGroup.update({
        where: { id },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.classTeacherUserId === undefined
            ? {}
            : { classTeacherUserId: input.classTeacherUserId }),
          ...(input.capacity === undefined ? {} : { capacity: input.capacity }),
          ...(input.programmeId === undefined ? {} : { programmeId: input.programmeId }),
        },
      });
    } catch (error) {
      throw this.translate(error, group.code);
    }
  }

  /**
   * Checked here for a readable message, and again by a trigger because the
   * consequence of getting it wrong is handing a parent or student the form
   * master's view of an entire class.
   */
  private async assertIsStaff(userId: string): Promise<void> {
    const staff = await this.prisma.staffProfile.findUnique({
      where: { userId },
      select: { userId: true },
    });

    if (!staff) {
      throw new ProblemException(
        'VALIDATION_FAILED',
        'A class teacher must be a member of staff. That account is not.',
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
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return new ProblemException(
          'DUPLICATE_RESOURCE',
          `A class with the code ${code} already exists in this academic year.`,
        );
      }
      if (error.code === 'P2003') {
        return new ProblemException(
          'UNPROCESSABLE',
          'That academic year, year group or programme could not be found.',
        );
      }
    }

    const message = error instanceof Error ? error.message : '';
    if (message.includes('must be a member of staff')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'A class teacher must be a member of staff.',
      );
    }
    if (message.includes('programme belongs to a different level')) {
      return new ProblemException(
        'VALIDATION_FAILED',
        'That programme belongs to a different level.',
      );
    }

    return error;
  }
}
