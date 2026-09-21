/**
 * Terminal reports — 02-api-surface.md §13.
 *
 * ONE ROUTE PER ACCESS CONDITION, deliberately.
 *
 * `reports.read` is held by all four base roles, but under four different
 * conditions: ANY_IN_SCOPE for an administrator, SELF for a student,
 * LINKED_CHILD for a parent. The guard requires the condition DECLARED BY THE
 * ROUTE to match the one on the grant, so a single /report-cards/:id serving
 * everybody is not possible — and that is the design working, not a limitation
 * to route around. Each path states in its decorator exactly whose data it is
 * willing to return, and the repository states it again.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { ReportCard, ReportCardBatch } from '@prisma/client';
import type { AuthenticatedRequest } from '../auth/auth-request';
import { RequirePermission } from '../auth/permissions.decorator';
import { ProblemException } from '../common/problem';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe';
import {
  buildBatchSchema,
  signOffSchema,
  type BuildBatchInput,
  type SignOffInput,
} from './dto/reports.dto';
import { ReportsRepository } from './reports.repository';

@Controller()
export class ReportsController {
  constructor(private readonly reports: ReportsRepository) {}

  // ── Administrators ────────────────────────────────────────────────────────

  @Post('report-card-batches')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('reports.review', 'ANY_IN_SCOPE')
  async build(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(buildBatchSchema)) body: BuildBatchInput,
  ): Promise<{ batchId: string; cards: number; skipped: string[] }> {
    return this.reports.buildBatch(
      this.scopeOf(request),
      body.academicPeriodId,
      body.classGroupId,
    );
  }

  @Get('report-card-batches/:id/report-cards')
  @RequirePermission('reports.read', 'ANY_IN_SCOPE')
  async listInBatch(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ data: ReportCard[] }> {
    return { data: await this.reports.listForBatch(this.scopeOf(request), id) };
  }

  @Post('report-card-batches/:id/review')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('reports.review', 'ANY_IN_SCOPE')
  async review(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<ReportCardBatch> {
    return this.reports.reviewBatch(this.scopeOf(request), id, request.auth.userId);
  }

  @Post('report-card-batches/:id/publish')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('reports.publish', 'ANY_IN_SCOPE')
  async publish(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<{ published: number }> {
    return this.reports.publishBatch(this.scopeOf(request), id, request.auth.userId);
  }

  @Post('report-card-batches/:id/signoff')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('reports.sign', 'ANY_IN_SCOPE')
  async signOff(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(signOffSchema)) body: SignOffInput,
  ): Promise<{ signed: true }> {
    return this.reports.signOff(id, body.signerRole, request.auth.userId, body.remark);
  }

  /** An administrator may read a card at any status, including drafts. */
  @Get('report-cards/:id')
  @RequirePermission('reports.read', 'ANY_IN_SCOPE')
  async readAsAdmin(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.reports.readAsAdmin(this.scopeOf(request), id);
  }

  // ── Students and parents ──────────────────────────────────────────────────
  //
  // Both paths return PUBLISHED cards only, and an unpublished card is
  // reported as missing rather than as forbidden — so a parent probing ids
  // cannot learn that a draft exists.

  @Get('me/report-cards')
  @RequirePermission('reports.read', 'SELF')
  async myReportCards(
    @Req() request: AuthenticatedRequest,
  ): Promise<{ data: ReportCard[] }> {
    return { data: await this.reports.listOwn(this.scopeOf(request), request.auth.userId) };
  }

  @Get('me/children/:studentId/report-cards')
  @RequirePermission('reports.read', 'LINKED_CHILD')
  async childReportCards(
    @Req() request: AuthenticatedRequest,
    @Param('studentId') studentId: string,
  ): Promise<{ data: ReportCard[] }> {
    return { data: await this.reports.listForChild(this.scopeOf(request), studentId) };
  }

  @Get('me/report-cards/:id')
  @RequirePermission('reports.read', 'SELF')
  async myReportCard(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.reports.readOwnCard(this.scopeOf(request), id, request.auth.userId);
  }

  @Get('me/children/report-cards/:id')
  @RequirePermission('reports.read', 'LINKED_CHILD')
  async childReportCard(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<unknown> {
    return this.reports.readOwnCard(this.scopeOf(request), id, request.auth.userId);
  }

  private scopeOf(request: AuthenticatedRequest): NonNullable<AuthenticatedRequest['scope']> {
    if (!request.scope) {
      throw ProblemException.permissionDenied('use this endpoint');
    }
    return request.scope;
  }
}
