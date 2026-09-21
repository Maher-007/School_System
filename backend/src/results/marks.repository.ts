/**
 * Marks and results — 01-database-schema.md §13, 02-api-surface.md §12.
 *
 * Scoped ASSIGNED, like attendance: a teacher enters marks for the classes
 * they actually teach and for nothing else. The offering list comes from
 * `scope.assignedOfferingIds`, which the guard resolves from live assignment
 * rows on every request — never from a parameter the caller supplied.
 *
 * TWO THINGS ARE DELIBERATE AND WORTH STATING.
 *
 * First, RESULTS ARE RECOMPUTED ON EVERY WRITE, inside the same transaction as
 * the marks. A separate "recompute" step would mean a window in which the
 * stored totals disagree with the marks they are derived from, and nothing
 * about a draft total is expensive enough to justify that window.
 *
 * Second, THIS IS THE DRAFT LAYER. Nothing here is visible to a parent or a
 * pupil. What they eventually see is the report card (§14), a snapshot taken
 * at publication, so a teacher still correcting a total on Tuesday afternoon
 * does not flicker on somebody's phone.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type CourseResult } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { EnterMarksInput, SubmitResultsInput } from './dto/results.dto';
import {
  assignPositions,
  bandFor,
  computeTotal,
  type Band,
  type ComponentWeight,
  type MarkValue,
  type SpecialCode,
} from './grading';

export interface ComponentView {
  id: string;
  code: string;
  name: string;
  componentGroup: string;
  weightPercent: number;
  maxRawScore: number;
  isRequired: boolean;
}

export interface MarksGridRow {
  studentId: string;
  courseEnrollmentId: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
  marks: Record<string, { rawScore: number | null; specialCode: string | null; version: number }>;
  total: number | null;
  gradeLabel: string | null;
  position: number | null;
  positionTied: boolean;
  status: string;
}

export interface MarksGrid {
  courseOfferingId: string;
  schemeName: string;
  gradingScaleName: string;
  components: ComponentView[];
  rows: MarksGridRow[];
  /** True once any result in this offering is SUBMITTED or LOCKED. */
  submitted: boolean;
}

/** The offering columns the grading pass needs, loaded once per call. */
interface OfferingContext {
  id: string;
  creditHours: Prisma.Decimal | null;
  academicPeriodId: string;
  schemeName: string;
  scaleId: string;
  scaleName: string;
  scoreDecimals: number;
  components: ComponentWeight[];
  componentViews: ComponentView[];
  bands: Band[];
}

@Injectable()
export class MarksRepository {
  constructor(private readonly prisma: PrismaService) {}

  async getGrid(scope: AccessScope, offeringId: string): Promise<MarksGrid> {
    this.requireAssignedOffering(scope, offeringId);
    const context = await this.loadOffering(offeringId);

    const enrollments = await this.liveEnrollments(offeringId);
    const enrollmentIds = enrollments.map((e) => e.id);

    const [marks, results] = await Promise.all([
      this.prisma.mark.findMany({
        where: { courseEnrollmentId: { in: enrollmentIds } },
        select: {
          courseEnrollmentId: true,
          assessmentComponentId: true,
          rawScore: true,
          specialCode: true,
          version: true,
        },
      }),
      this.prisma.courseResult.findMany({
        where: { courseEnrollmentId: { in: enrollmentIds } },
      }),
    ]);

    const resultByEnrollment = new Map(results.map((r) => [r.courseEnrollmentId, r]));

    const rows: MarksGridRow[] = enrollments
      .map((enrollment) => {
        const result = resultByEnrollment.get(enrollment.id);
        const cells: MarksGridRow['marks'] = {};

        for (const mark of marks) {
          if (mark.courseEnrollmentId !== enrollment.id) continue;
          cells[mark.assessmentComponentId] = {
            rawScore: mark.rawScore === null ? null : mark.rawScore.toNumber(),
            specialCode: mark.specialCode,
            version: mark.version,
          };
        }

        return {
          studentId: enrollment.studentId,
          courseEnrollmentId: enrollment.id,
          firstName: enrollment.student.user.firstName,
          lastName: enrollment.student.user.lastName,
          admissionNumber: enrollment.student.admissionNumber,
          marks: cells,
          total: result?.totalScore == null ? null : result.totalScore.toNumber(),
          gradeLabel: result?.gradeLabel ?? null,
          position: result?.position ?? null,
          positionTied: result?.positionTied ?? false,
          status: result?.status ?? 'IN_PROGRESS',
        };
      })
      .sort((a, b) => a.lastName.localeCompare(b.lastName));

    return {
      courseOfferingId: offeringId,
      schemeName: context.schemeName,
      gradingScaleName: context.scaleName,
      components: context.componentViews,
      rows,
      submitted: results.some((r) => r.status !== 'IN_PROGRESS'),
    };
  }

  /**
   * Enter or correct marks, then recompute the whole offering.
   *
   * ONE TRANSACTION, ALL OR NOTHING. A half-saved batch is worse than an
   * unsaved one: the teacher cannot tell which pupils were recorded without
   * reading every row back, and the totals in between belong to neither state.
   */
  async enterMarks(
    scope: AccessScope,
    offeringId: string,
    input: EnterMarksInput,
    enteredById: string,
  ): Promise<{ recorded: number; results: number }> {
    this.requireAssignedOffering(scope, offeringId);
    const context = await this.loadOffering(offeringId);

    const enrollments = await this.liveEnrollments(offeringId);
    const enrollmentByStudent = new Map(enrollments.map((e) => [e.studentId, e.id]));
    const componentIds = new Set(context.components.map((c) => c.id));

    // Refuse the batch outright rather than dropping the offending rows. A
    // teacher told "38 of 40 marks saved" has no way to find the other two.
    const strangers = input.marks.filter((m) => !enrollmentByStudent.has(m.studentId));
    if (strangers.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${strangers.length} pupil(s) in this batch are not enrolled in this subject.`,
      );
    }

    const foreign = input.marks.filter((m) => !componentIds.has(m.assessmentComponentId));
    if (foreign.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'One or more marks name an assessment component that does not belong to this subject.',
      );
    }

    // Checked here so the reply names the component and its maximum. The
    // database repeats the rule as a trigger, because this check is only as
    // good as the code path that reached it.
    const byComponentId = new Map(context.components.map((c) => [c.id, c]));
    for (const mark of input.marks) {
      const component = byComponentId.get(mark.assessmentComponentId);
      if (component && mark.rawScore !== undefined && mark.rawScore > component.maxRawScore) {
        throw new ProblemException(
          'UNPROCESSABLE',
          `A score of ${mark.rawScore} is above the maximum of ${component.maxRawScore} for "${component.code}".`,
        );
      }
    }

    await this.assertNothingLocked(enrollments.map((e) => e.id));

    const results = await this.prisma.$transaction(async (tx) => {
      for (const mark of input.marks) {
        const courseEnrollmentId = enrollmentByStudent.get(mark.studentId) as string;
        const values = {
          rawScore: mark.rawScore ?? null,
          specialCode: (mark.specialCode ?? null) as SpecialCode | null,
        };

        await tx.mark.upsert({
          where: {
            courseEnrollmentId_assessmentComponentId: {
              courseEnrollmentId,
              assessmentComponentId: mark.assessmentComponentId,
            },
          },
          create: {
            courseEnrollmentId,
            assessmentComponentId: mark.assessmentComponentId,
            courseOfferingId: offeringId,
            enteredById,
            ...values,
          },
          update: { ...values, updatedById: enteredById, version: { increment: 1 } },
        });
      }

      return this.recompute(tx, context, enrollments);
    });

    return { recorded: input.marks.length, results };
  }

  async listResults(scope: AccessScope, offeringId: string): Promise<CourseResult[]> {
    this.requireAssignedOffering(scope, offeringId);

    return this.prisma.courseResult.findMany({
      where: { courseOfferingId: offeringId },
      orderBy: [{ position: 'asc' }, { totalScore: 'desc' }],
    });
  }

  /**
   * Hand the offering's results in.
   *
   * SUBMITTED is not published — it means the teacher has finished, and the
   * results are ready for a head of department to review and for §14 to turn
   * into report cards. Parents still see nothing.
   *
   * A result with no total cannot be submitted. That is the whole value of the
   * step: it is the moment the missing marks have to be faced, rather than
   * surfacing as a blank cell on a printed report card.
   */
  async submitResults(
    scope: AccessScope,
    offeringId: string,
    input: SubmitResultsInput,
    submittedById: string,
  ): Promise<{ submitted: number }> {
    this.requireAssignedOffering(scope, offeringId);
    const context = await this.loadOffering(offeringId);

    const enrollments = await this.liveEnrollments(offeringId);
    if (enrollments.length === 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'Nobody is enrolled in this subject, so there are no results to submit.',
      );
    }

    await this.assertNothingLocked(enrollments.map((e) => e.id));

    const remarkByStudent = new Map((input.remarks ?? []).map((r) => [r.studentId, r.remark]));
    const unknown = [...remarkByStudent.keys()].filter(
      (id) => !enrollments.some((e) => e.studentId === id),
    );
    if (unknown.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${unknown.length} remark(s) name a pupil who is not enrolled in this subject.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      // Recompute first, so what is submitted is what the marks currently say
      // rather than whatever the last write happened to leave behind.
      await this.recompute(tx, context, enrollments);

      const results = await tx.courseResult.findMany({
        where: { courseOfferingId: offeringId },
        select: { id: true, studentId: true, totalScore: true, status: true },
      });

      const incomplete = results.filter((r) => r.totalScore === null);
      if (incomplete.length > 0 || results.length < enrollments.length) {
        const missing = incomplete.length + (enrollments.length - results.length);
        throw new ProblemException(
          'UNPROCESSABLE',
          `${missing} pupil(s) still have marks outstanding, so these results cannot be submitted yet.`,
        );
      }

      const submittedAt = new Date();
      for (const result of results) {
        await tx.courseResult.update({
          where: { id: result.id },
          data: {
            status: 'SUBMITTED',
            submittedById,
            submittedAt,
            teacherRemark: remarkByStudent.get(result.studentId) ?? undefined,
            version: { increment: 1 },
          },
        });
      }

      return { submitted: results.length };
    });
  }

  // ── Computation ────────────────────────────────────────────────────────────

  /**
   * Recompute every result in the offering: total, grade, pass, GPA
   * contribution and rank.
   *
   * THE WHOLE OFFERING, not just the pupils whose marks changed, because
   * POSITION IS RELATIVE. One pupil's 92 moves everybody below them down, so
   * recomputing only the changed rows would leave a set of positions that no
   * ordering of the marks could produce.
   */
  private async recompute(
    tx: Prisma.TransactionClient,
    context: OfferingContext,
    enrollments: Array<{ id: string; studentId: string }>,
  ): Promise<number> {
    const enrollmentIds = enrollments.map((e) => e.id);

    const marks = await tx.mark.findMany({
      where: { courseEnrollmentId: { in: enrollmentIds } },
      select: {
        courseEnrollmentId: true,
        assessmentComponentId: true,
        rawScore: true,
        specialCode: true,
      },
    });

    const marksByEnrollment = new Map<string, MarkValue[]>();
    for (const mark of marks) {
      const list = marksByEnrollment.get(mark.courseEnrollmentId) ?? [];
      list.push({
        componentId: mark.assessmentComponentId,
        rawScore: mark.rawScore === null ? null : mark.rawScore.toNumber(),
        specialCode: mark.specialCode as SpecialCode | null,
      });
      marksByEnrollment.set(mark.courseEnrollmentId, list);
    }

    const totals = enrollments.map((enrollment) => {
      const outcome = computeTotal(
        context.components,
        marksByEnrollment.get(enrollment.id) ?? [],
        context.scoreDecimals,
      );
      return {
        enrollment,
        courseEnrollmentId: enrollment.id,
        total: outcome.kind === 'TOTAL' ? outcome.total : null,
      };
    });

    const rankings = assignPositions(totals);
    const creditHours = context.creditHours;
    const computedAt = new Date();

    for (const row of totals) {
      const band = row.total === null ? null : bandFor(context.bands, row.total);
      const ranking = rankings.get(row.courseEnrollmentId);

      // Quality points only mean something on a GRADE_POINTS scale with credit
      // hours to weight them — a JHS term has neither, and a zero there would
      // read as a failed course rather than as "not applicable".
      const gradePoint = band?.gradePoint ?? null;
      const qualityPoints =
        gradePoint !== null && creditHours !== null
          ? new Prisma.Decimal(gradePoint).mul(creditHours)
          : null;

      const values = {
        totalScore: row.total,
        gradingScaleId: context.scaleId,
        gradingScaleBandId: band?.id ?? null,
        gradeLabel: band?.gradeLabel ?? null,
        gradePoint,
        creditHours: gradePoint !== null ? creditHours : null,
        qualityPoints,
        isPass: band?.isPass ?? null,
        position: ranking?.position ?? null,
        positionTied: ranking?.tied ?? false,
        computedAt,
      };

      await tx.courseResult.upsert({
        where: { courseEnrollmentId: row.courseEnrollmentId },
        create: {
          courseEnrollmentId: row.courseEnrollmentId,
          courseOfferingId: context.id,
          academicPeriodId: context.academicPeriodId,
          studentId: row.enrollment.studentId,
          ...values,
        },
        update: { ...values, version: { increment: 1 } },
      });
    }

    return totals.length;
  }

  // ── Loading ────────────────────────────────────────────────────────────────

  private async loadOffering(offeringId: string): Promise<OfferingContext> {
    const offering = await this.prisma.courseOffering.findUnique({
      where: { id: offeringId },
      select: {
        id: true,
        creditHours: true,
        academicPeriodId: true,
        status: true,
        assessmentScheme: {
          select: {
            name: true,
            status: true,
            components: {
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                code: true,
                name: true,
                componentGroup: true,
                weightPercent: true,
                maxRawScore: true,
                isRequired: true,
              },
            },
          },
        },
        gradingScale: {
          select: {
            id: true,
            name: true,
            status: true,
            scoreDecimals: true,
            bands: {
              select: {
                id: true,
                minScore: true,
                gradeLabel: true,
                gradePoint: true,
                isPass: true,
              },
            },
          },
        },
      },
    });

    if (!offering) throw ProblemException.notFound('That subject');

    // The offering is reachable — the caller teaches it — so this is a real
    // configuration problem to report, not a scope boundary to conceal.
    if (!offering.assessmentScheme || !offering.gradingScale) {
      throw new ProblemException(
        'STATE_INVALID',
        'This subject has no marking scheme or grading scale set yet, so marks cannot be entered. An administrator needs to attach one.',
      );
    }

    if (offering.assessmentScheme.status !== 'ACTIVE' || offering.gradingScale.status !== 'ACTIVE') {
      throw new ProblemException(
        'STATE_INVALID',
        'This subject’s marking scheme or grading scale is not active, so marks cannot be entered against it.',
      );
    }

    const componentViews: ComponentView[] = offering.assessmentScheme.components.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      componentGroup: c.componentGroup,
      weightPercent: c.weightPercent.toNumber(),
      maxRawScore: c.maxRawScore.toNumber(),
      isRequired: c.isRequired,
    }));

    return {
      id: offering.id,
      creditHours: offering.creditHours,
      academicPeriodId: offering.academicPeriodId,
      schemeName: offering.assessmentScheme.name,
      scaleId: offering.gradingScale.id,
      scaleName: offering.gradingScale.name,
      scoreDecimals: offering.gradingScale.scoreDecimals,
      componentViews,
      components: componentViews.map(({ id, code, weightPercent, maxRawScore, isRequired }) => ({
        id,
        code,
        weightPercent,
        maxRawScore,
        isRequired,
      })),
      bands: offering.gradingScale.bands.map((b) => ({
        id: b.id,
        minScore: b.minScore.toNumber(),
        gradeLabel: b.gradeLabel,
        gradePoint: b.gradePoint === null ? null : b.gradePoint.toNumber(),
        isPass: b.isPass,
      })),
    };
  }

  /**
   * Pupils whose marks count. A dropped enrollment is excluded, so somebody who
   * left the subject in week three does not sit in the grid collecting zeros
   * and depressing everyone else's position.
   */
  private async liveEnrollments(offeringId: string): Promise<
    Array<{
      id: string;
      studentId: string;
      student: { admissionNumber: string; user: { firstName: string; lastName: string } };
    }>
  > {
    return this.prisma.courseEnrollment.findMany({
      where: {
        courseOfferingId: offeringId,
        status: { in: ['REGISTERED', 'COMPLETED'] },
        student: { deletedAt: null },
      },
      select: {
        id: true,
        studentId: true,
        student: {
          select: {
            admissionNumber: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
  }

  /**
   * Refuse the whole batch if any result is already published.
   *
   * The database refuses the individual write too. This check exists so the
   * refusal is one sentence about publication rather than a trigger firing
   * partway through a batch the teacher believed was going to save.
   */
  private async assertNothingLocked(enrollmentIds: string[]): Promise<void> {
    const locked = await this.prisma.courseResult.count({
      where: { courseEnrollmentId: { in: enrollmentIds }, status: 'LOCKED' },
    });

    if (locked > 0) {
      throw new ProblemException(
        'STATE_INVALID',
        'These results have been published. Changing a published mark needs a grade amendment, which a second member of staff has to approve.',
      );
    }
  }

  private requireAssignedOffering(scope: AccessScope, offeringId: string): void {
    if (scope.assignedOfferingIds.includes(offeringId)) return;

    // NOT_FOUND rather than FORBIDDEN: a 403 would confirm the subject exists
    // and, over enough requests, map the whole timetable (API §4.2.3).
    throw ProblemException.notFound('That subject');
  }
}
