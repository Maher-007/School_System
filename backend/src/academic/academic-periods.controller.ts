/**
 * Academic periods — 02-api-surface.md §8.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req } from '@nestjs/common';
import type { AcademicPeriod } from '@prisma/client';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { AcademicPeriodsRepository } from './academic-periods.repository';
import {
  createAcademicPeriodSchema,
  currentPeriodSchema,
  listAcademicPeriodsSchema,
  updatePeriodStatusSchema,
  type CreateAcademicPeriodInput,
  type CurrentPeriodQuery,
  type ListAcademicPeriodsQuery,
  type UpdatePeriodStatusInput,
} from './dto/academic-period.dto';

@Controller('academic-periods')
export class AcademicPeriodsController {
  constructor(private readonly periods: AcademicPeriodsRepository) {}

  @Get()
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listAcademicPeriodsSchema)) query: ListAcademicPeriodsQuery,
  ): Promise<{ data: AcademicPeriod[] }> {
    return { data: await this.periods.list(this.scopeOf(request), query) };
  }

  @Get('current')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async current(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(currentPeriodSchema)) query: CurrentPeriodQuery,
  ): Promise<AcademicPeriod> {
    const period = await this.periods.findCurrent(this.scopeOf(request), query.levelId);

    if (!period) {
      throw new ProblemException(
        'NOT_FOUND',
        'No academic period covers today for that level. It may be a vacation, or the periods may not be set up yet.',
      );
    }

    return period;
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('academic_years.manage', 'ANY_IN_SCOPE')
  async create(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createAcademicPeriodSchema)) body: CreateAcademicPeriodInput,
  ): Promise<AcademicPeriod> {
    return this.periods.create(this.scopeOf(request), body);
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('academic_years.manage', 'ANY_IN_SCOPE')
  async setStatus(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updatePeriodStatusSchema)) body: UpdatePeriodStatusInput,
  ): Promise<AcademicPeriod> {
    return this.periods.setStatus(this.scopeOf(request), id, body);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
