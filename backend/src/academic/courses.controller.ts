/**
 * Course catalogue — 02-api-surface.md §8.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Course } from '@prisma/client';
import type { OffsetResult } from '@sms/shared';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { CoursesRepository } from './courses.repository';
import {
  createCourseSchema,
  listCoursesSchema,
  updateCourseSchema,
  type CreateCourseInput,
  type ListCoursesQuery,
  type UpdateCourseInput,
} from './dto/course.dto';

@Controller('courses')
export class CoursesController {
  constructor(private readonly courses: CoursesRepository) {}

  @Get()
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listCoursesSchema)) query: ListCoursesQuery,
  ): Promise<OffsetResult<Course>> {
    const { data, total } = await this.courses.list(this.scopeOf(request), query);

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

  @Get(':id')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async findOne(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<Course> {
    return this.courses.findOne(this.scopeOf(request), id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('courses.manage', 'ANY_IN_SCOPE')
  async create(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createCourseSchema)) body: CreateCourseInput,
  ): Promise<Course> {
    return this.courses.create(this.scopeOf(request), body);
  }

  @Patch(':id')
  @RequirePermission('courses.manage', 'ANY_IN_SCOPE')
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateCourseSchema)) body: UpdateCourseInput,
  ): Promise<Course> {
    return this.courses.update(this.scopeOf(request), id, body);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
