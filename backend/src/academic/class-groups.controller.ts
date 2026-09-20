/**
 * Class groups — 02-api-surface.md §8.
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
import type { ClassGroup } from '@prisma/client';
import type { OffsetResult } from '@sms/shared';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { ClassGroupsRepository } from './class-groups.repository';
import {
  createClassGroupSchema,
  listClassGroupsSchema,
  updateClassGroupSchema,
  type CreateClassGroupInput,
  type ListClassGroupsQuery,
  type UpdateClassGroupInput,
} from './dto/class-group.dto';

@Controller('class-groups')
export class ClassGroupsController {
  constructor(private readonly classGroups: ClassGroupsRepository) {}

  @Get()
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listClassGroupsSchema)) query: ListClassGroupsQuery,
  ): Promise<OffsetResult<ClassGroup>> {
    const { data, total } = await this.classGroups.list(this.scopeOf(request), query);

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
  ): Promise<ClassGroup> {
    return this.classGroups.findOne(this.scopeOf(request), id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('academic_structure.manage', 'ANY_IN_SCOPE')
  async create(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createClassGroupSchema)) body: CreateClassGroupInput,
  ): Promise<ClassGroup> {
    return this.classGroups.create(this.scopeOf(request), body);
  }

  @Patch(':id')
  @RequirePermission('academic_structure.manage', 'ANY_IN_SCOPE')
  async update(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateClassGroupSchema)) body: UpdateClassGroupInput,
  ): Promise<ClassGroup> {
    return this.classGroups.update(this.scopeOf(request), id, body);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
