/**
 * Running the school — 02-api-surface.md §7, §8.
 *
 * The endpoints that were missing. Everything downstream already existed and
 * depended on rows that could only be made by hand against the database, which
 * is why the repository had to ship a demo script to give anyone something to
 * test against.
 *
 * All ANY_IN_SCOPE administrative work, except the two reads that a teacher
 * legitimately needs: the level list and a class roster.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { ClassGroupEnrollment, CourseOffering, Level } from '@prisma/client';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import {
  addToClassSchema,
  assignTeacherSchema,
  createLevelSchema,
  createOfferingSchema,
  createStudentSchema,
  dropEnrollmentSchema,
  enrolStudentsSchema,
  listOfferingsSchema,
  listStudentsSchema,
  updateLevelSchema,
  updateStudentSchema,
  type AddToClassInput,
  type AssignTeacherInput,
  type CreateLevelInput,
  type CreateOfferingInput,
  type CreateStudentInput,
  type DropEnrollmentInput,
  type EnrolStudentsInput,
  type ListOfferingsQuery,
  type ListStudentsQuery,
  type UpdateLevelInput,
  type UpdateStudentInput,
} from './dto/operations.dto';
import { OperationsRepository } from './operations.repository';

@Controller()
export class OperationsController {
  constructor(private readonly ops: OperationsRepository) {}

  // ── Levels ────────────────────────────────────────────────────────────────

  @Get('levels')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async listLevels(@Req() request: AuthenticatedRequest): Promise<{ data: Level[] }> {
    return { data: await this.ops.listLevels(this.scopeOf(request)) };
  }

  @Post('levels')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('academic_structure.manage', 'ANY_IN_SCOPE')
  async createLevel(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createLevelSchema)) body: CreateLevelInput,
  ): Promise<Level> {
    return this.ops.createLevel(this.scopeOf(request), body);
  }

  /** `periodType` is not updatable; see the repository for why. */
  @Patch('levels/:id')
  @RequirePermission('academic_structure.manage', 'ANY_IN_SCOPE')
  async updateLevel(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateLevelSchema)) body: UpdateLevelInput,
  ): Promise<Level> {
    return this.ops.updateLevel(this.scopeOf(request), id, body);
  }

  // ── Course offerings ──────────────────────────────────────────────────────

  @Get('course-offerings')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async listOfferings(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listOfferingsSchema)) query: ListOfferingsQuery,
  ): Promise<{ data: CourseOffering[] }> {
    return { data: await this.ops.listOfferings(this.scopeOf(request), query) };
  }

  @Post('course-offerings')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('offerings.manage', 'ANY_IN_SCOPE')
  async createOffering(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createOfferingSchema)) body: CreateOfferingInput,
  ): Promise<CourseOffering> {
    return this.ops.createOffering(this.scopeOf(request), body);
  }

  // ── Teacher assignments ───────────────────────────────────────────────────

  @Post('course-offerings/:id/teachers')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('teacher_assignments.manage', 'ANY_IN_SCOPE')
  async assignTeacher(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(assignTeacherSchema)) body: AssignTeacherInput,
  ): Promise<{ assignmentId: string }> {
    return this.ops.assignTeacher(this.scopeOf(request), id, body, request.auth.userId);
  }

  /** Ends the assignment. Rights stop on the next request; history remains. */
  @Delete('course-offerings/:id/teachers/:assignmentId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('teacher_assignments.manage', 'ANY_IN_SCOPE')
  async unassignTeacher(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
  ): Promise<{ ended: true }> {
    return this.ops.unassignTeacher(this.scopeOf(request), id, assignmentId);
  }

  // ── Course enrolments ─────────────────────────────────────────────────────

  @Post('course-offerings/:id/enrollments')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('enrollments.manage', 'ANY_IN_SCOPE')
  async enrolStudents(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(enrolStudentsSchema)) body: EnrolStudentsInput,
  ): Promise<{ enrolled: number; alreadyEnrolled: number }> {
    return this.ops.enrolStudents(this.scopeOf(request), id, body, request.auth.userId);
  }

  @Delete('course-offerings/:id/enrollments/:studentId')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('enrollments.manage', 'ANY_IN_SCOPE')
  async dropEnrollment(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Param('studentId') studentId: string,
    @Body(new ZodValidationPipe(dropEnrollmentSchema)) body: DropEnrollmentInput,
  ): Promise<{ dropped: true }> {
    return this.ops.dropEnrollment(this.scopeOf(request), id, studentId, body);
  }

  // ── Class membership ──────────────────────────────────────────────────────

  @Get('class-groups/:id/enrollments')
  @RequirePermission('academic_structure.read', 'ANY_IN_SCOPE')
  async listClassMembers(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ data: ClassGroupEnrollment[] }> {
    return { data: await this.ops.listClassMembers(this.scopeOf(request), id) };
  }

  @Post('class-groups/:id/enrollments')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('enrollments.manage', 'ANY_IN_SCOPE')
  async addToClass(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(addToClassSchema)) body: AddToClassInput,
  ): Promise<{ added: number; transferred: number }> {
    return this.ops.addToClass(this.scopeOf(request), id, body, request.auth.userId);
  }

  // ── Students ──────────────────────────────────────────────────────────────

  @Get('students')
  @RequirePermission('students.read', 'ANY_IN_SCOPE')
  async listStudents(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(listStudentsSchema)) query: ListStudentsQuery,
  ): Promise<{ data: unknown[] }> {
    return { data: await this.ops.listStudents(this.scopeOf(request), query) };
  }

  @Get('students/:id')
  @RequirePermission('students.read', 'ANY_IN_SCOPE')
  async getStudent(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.ops.getStudent(this.scopeOf(request), id);
  }

  @Post('students')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('students.manage', 'ANY_IN_SCOPE')
  async createStudent(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createStudentSchema)) body: CreateStudentInput,
  ): Promise<unknown> {
    return this.ops.createStudent(this.scopeOf(request), body);
  }

  @Patch('students/:id')
  @RequirePermission('students.manage', 'ANY_IN_SCOPE')
  async updateStudent(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updateStudentSchema)) body: UpdateStudentInput,
  ): Promise<unknown> {
    return this.ops.updateStudent(this.scopeOf(request), id, body);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
