/**
 * Marks and results — 02-api-surface.md §12.
 *
 * The marking routes are ASSIGNED, which only a TEACHER holds: a teacher marks
 * the classes they teach and nothing else. The scheme routes are ANY_IN_SCOPE
 * and belong to administrators, because deciding that the exam is worth 70% is
 * a different job from marking the exam.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { AssessmentScheme, CourseResult } from '@prisma/client';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import { AssessmentRepository } from './assessment.repository';
import {
  attachSchemeSchema,
  createSchemeSchema,
  enterMarksSchema,
  submitResultsSchema,
  type AttachSchemeInput,
  type CreateSchemeInput,
  type EnterMarksInput,
  type SubmitResultsInput,
} from './dto/results.dto';
import { MarksRepository, type MarksGrid } from './marks.repository';

@Controller()
export class ResultsController {
  constructor(
    private readonly marks: MarksRepository,
    private readonly assessment: AssessmentRepository,
  ) {}

  // ── Marking ───────────────────────────────────────────────────────────────

  /** The marks-entry grid: components across, pupils down. */
  @Get('course-offerings/:id/marks')
  @RequirePermission('marks.read', 'ASSIGNED')
  async grid(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<MarksGrid> {
    return this.marks.getGrid(this.scopeOf(request), id);
  }

  @Put('course-offerings/:id/marks')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('marks.enter', 'ASSIGNED')
  async enterMarks(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(enterMarksSchema)) body: EnterMarksInput,
  ): Promise<{ recorded: number; results: number }> {
    return this.marks.enterMarks(this.scopeOf(request), id, body, request.auth.userId);
  }

  @Get('course-offerings/:id/results')
  @RequirePermission('marks.read', 'ASSIGNED')
  async results(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ data: CourseResult[] }> {
    return { data: await this.marks.listResults(this.scopeOf(request), id) };
  }

  @Post('course-offerings/:id/results/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('results.submit', 'ASSIGNED')
  async submit(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(submitResultsSchema)) body: SubmitResultsInput,
  ): Promise<{ submitted: number }> {
    return this.marks.submitResults(this.scopeOf(request), id, body, request.auth.userId);
  }

  // ── Configuration ─────────────────────────────────────────────────────────

  @Get('assessment-schemes')
  @RequirePermission('assessment_schemes.manage', 'ANY_IN_SCOPE')
  async listSchemes(
    @Req() request: AuthenticatedRequest,
  ): Promise<{ data: AssessmentScheme[] }> {
    return { data: await this.assessment.listSchemes(this.scopeOf(request)) };
  }

  @Post('assessment-schemes')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('assessment_schemes.manage', 'ANY_IN_SCOPE')
  async createScheme(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createSchemeSchema)) body: CreateSchemeInput,
  ): Promise<AssessmentScheme> {
    return this.assessment.createScheme(this.scopeOf(request), body);
  }

  @Put('course-offerings/:id/assessment-scheme')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('assessment_schemes.manage', 'ANY_IN_SCOPE')
  async attachScheme(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(attachSchemeSchema)) body: AttachSchemeInput,
  ): Promise<{ courseOfferingId: string; assessmentSchemeId: string; gradingScaleId: string }> {
    return this.assessment.attachToOffering(this.scopeOf(request), id, body);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
