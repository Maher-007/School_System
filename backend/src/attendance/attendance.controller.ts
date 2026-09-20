/**
 * Taking the register — 02-api-surface.md §11.
 *
 * Every route here is scoped ASSIGNED, which only a TEACHER holds. Taking
 * attendance is the teacher's job, and the scope confines it to the classes
 * they actually teach.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { ClassSession } from '@prisma/client';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { AttendanceRepository, type RegisterEntry } from './attendance.repository';
import {
  createSessionSchema,
  listSessionsSchema,
  submitRegisterSchema,
  type CreateSessionInput,
  type ListSessionsQuery,
  type SubmitRegisterInput,
} from './dto/attendance.dto';

@Controller('class-sessions')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceRepository) {}

  /**
   * A teacher's lessons. With `pending=true` this is the "registers still to
   * take" list that sits at the top of the teacher dashboard.
   */
  @Get()
  @RequirePermission('student_attendance.record', 'ASSIGNED')
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listSessionsSchema)) query: ListSessionsQuery,
  ): Promise<{ data: ClassSession[] }> {
    return { data: await this.attendance.listSessions(this.scopeOf(request), query) };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('student_attendance.record', 'ASSIGNED')
  async createSession(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createSessionSchema)) body: CreateSessionInput,
  ): Promise<ClassSession> {
    return this.attendance.createSession(this.scopeOf(request), body);
  }

  @Get(':id/register')
  @RequirePermission('student_attendance.record', 'ASSIGNED')
  async register(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ session: ClassSession; entries: RegisterEntry[] }> {
    return this.attendance.getRegister(this.scopeOf(request), id);
  }

  @Put(':id/register')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('student_attendance.record', 'ASSIGNED')
  async submit(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(submitRegisterSchema)) body: SubmitRegisterInput,
  ): Promise<{ recorded: number }> {
    return this.attendance.submitRegister(
      this.scopeOf(request),
      id,
      body,
      request.auth.userId,
    );
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
