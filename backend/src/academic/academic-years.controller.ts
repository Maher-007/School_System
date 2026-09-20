/**
 * Academic years — 02-api-surface.md §8.
 *
 * Reading is open to any signed-in role that holds `academic_structure.read`:
 * a teacher needs to know which year is current. Writing requires
 * `academic_years.manage` and, in the repository, institution scope.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import type { AcademicYear } from '@prisma/client';
import type { OffsetResult } from '@sms/shared';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { AcademicYearsRepository } from './academic-years.repository';
import {
  createAcademicYearSchema,
  listAcademicYearsSchema,
  type CreateAcademicYearInput,
  type ListAcademicYearsQuery,
} from './dto/academic-year.dto';

@Controller('academic-years')
export class AcademicYearsController {
  constructor(private readonly years: AcademicYearsRepository) {}

  @Get()
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listAcademicYearsSchema)) query: ListAcademicYearsQuery,
  ): Promise<OffsetResult<AcademicYear>> {
    const scope = this.scopeOf(request);
    const { data, total } = await this.years.list(scope, query);

    return {
      data,
      page: {
        page: query.page,
        perPage: query.perPage,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.perPage)),
      },
    };
  }

  @Get('current')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async current(@Req() request: AuthenticatedRequest): Promise<AcademicYear> {
    this.scopeOf(request);
    const year = await this.years.findCurrent();

    if (!year) {
      // A distinct, actionable message: this is a setup state, not a lookup
      // failure, and the reader can fix it.
      throw new ProblemException(
        'NOT_FOUND',
        'No academic year has been set as current yet. An administrator needs to set one.',
      );
    }

    return year;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('academic_years.manage', 'ANY_IN_SCOPE')
  async create(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createAcademicYearSchema)) body: CreateAcademicYearInput,
  ): Promise<AcademicYear> {
    return this.years.create(this.scopeOf(request), body);
  }

  @Post(':id/set-current')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('academic_years.manage', 'ANY_IN_SCOPE')
  async setCurrent(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<AcademicYear> {
    return this.years.setCurrent(this.scopeOf(request), id);
  }

  /** The guard populates this; its absence means the chain did not run. */
  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
