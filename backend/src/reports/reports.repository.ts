/**
 * Terminal reports — 01-database-schema.md §14, 02-api-surface.md §13.
 *
 * Build, review, publish. Three states, three different people, and the
 * separation is the point: the teacher who marked the work does not decide
 * when a parent sees it.
 *
 * THE BUILD COPIES EVERYTHING. A report card line duplicates the subject
 * name, the teacher's name, the score and the class statistics as they stood
 * at build time. That duplication is the feature — see the §14 header in
 * schema.prisma — and it is why this file reads more like a transcription than
 * a query.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type ReportCard, type ReportCardBatch } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import {
  accumulate,
  aggregateSemester,
  aggregateTerm,
  classAverageFor,
  classHighestFor,
  rankByAverage,
  type ResultForCard,
} from './report-builder';

const num = (d: Prisma.Decimal | null): number | null => (d === null ? null : d.toNumber());

@Injectable()
export class ReportsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Build ─────────────────────────────────────────────────────────────────

  /**
   * Builds — or rebuilds — every DRAFT card for a class in one term.
   *
   * REBUILDING IS FREE WHILE DRAFT and impossible afterwards. An administrator
   * who spots a missing subject fixes it upstream and builds again; there is
   * no partial-repair path, because a half-rebuilt card is a card nobody can
   * reason about.
   *
   * Only SUBMITTED results are included. An IN_PROGRESS result is a teacher
   * still working, and putting it on a report card would publish a number
   * they had not finished choosing.
   */
  async buildBatch(
    scope: AccessScope,
    academicPeriodId: string,
    classGroupId: string,
  ): Promise<{ batchId: string; cards: number; skipped: string[] }> {
    this.requireInstitutionScope(scope);

    const [period, classGroup] = await Promise.all([
      this.prisma.academicPeriod.findUnique({
        where: { id: academicPeriodId },
        select: { id: true, levelId: true, periodType: true, academicYearId: true },
      }),
      this.prisma.classGroup.findUnique({
        where: { id: classGroupId },
        select: { id: true, levelId: true, academicYearId: true, name: true },
      }),
    ]);

    if (!period) throw ProblemException.notFound('That term');
    if (!classGroup) throw ProblemException.notFound('That class');

    // A class belongs to a level; a term belongs to a level. Building a JHS 2
    // report from a University semester is nonsense that would otherwise
    // produce a card the CHECK constraints then reject in a confusing way.
    if (period.levelId !== classGroup.levelId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That term and that class belong to different levels.',
      );
    }
    if (period.academicYearId !== classGroup.academicYearId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That term and that class belong to different academic years.',
      );
    }

    const batch = await this.prisma.reportCardBatch.upsert({
      where: {
        academicPeriodId_classGroupId: { academicPeriodId, classGroupId },
      },
      create: { academicPeriodId, classGroupId, status: 'DRAFT' },
      update: {},
      select: { id: true, status: true },
    });

    if (batch.status === 'PUBLISHED') {
      throw new ProblemException(
        'STATE_INVALID',
        'These report cards have already been published, so they cannot be rebuilt. Withdraw them first.',
      );
    }

    const pupils = await this.prisma.classGroupEnrollment.findMany({
      where: { classGroupId, status: 'ACTIVE', student: { deletedAt: null } },
      select: { studentId: true },
    });

    if (pupils.length === 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'Nobody is currently enrolled in that class, so there are no report cards to build.',
      );
    }

    const studentIds = pupils.map((p) => p.studentId);

    // Everything the cards are built from, in one read: the class is the unit
    // of both the build and the statistics on it.
    const results = await this.prisma.courseResult.findMany({
      where: {
        studentId: { in: studentIds },
        academicPeriodId,
        status: { in: ['SUBMITTED', 'LOCKED'] },
      },
      select: {
        id: true,
        studentId: true,
        courseEnrollmentId: true,
        courseOfferingId: true,
        totalScore: true,
        gradeLabel: true,
        gradePoint: true,
        creditHours: true,
        qualityPoints: true,
        isPass: true,
        position: true,
        positionTied: true,
        teacherRemark: true,
        offering: {
          select: {
            id: true,
            courseId: true,
            course: { select: { code: true, name: true } },
            teachers: {
              where: { unassignedAt: null },
              orderBy: { role: 'asc' },
              take: 1,
              select: {
                teacher: { select: { user: { select: { firstName: true, lastName: true } } } },
              },
            },
            assessmentScheme: {
              select: {
                components: {
                  orderBy: { sortOrder: 'asc' },
                  select: {
                    id: true,
                    code: true,
                    name: true,
                    componentGroup: true,
                    weightPercent: true,
                    maxRawScore: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const marks = await this.prisma.mark.findMany({
      where: { courseEnrollmentId: { in: results.map((r) => r.courseEnrollmentId) } },
      select: {
        courseEnrollmentId: true,
        assessmentComponentId: true,
        rawScore: true,
        specialCode: true,
      },
    });

    // Class statistics per offering, computed once from the whole cohort
    // rather than per card, so every pupil's report quotes the same figures.
    const statsByOffering = this.offeringStatistics(results);

    const byStudent = new Map<string, typeof results>();
    for (const result of results) {
      const list = byStudent.get(result.studentId) ?? [];
      list.push(result);
      byStudent.set(result.studentId, list);
    }

    const averages: Array<{ studentId: string; average: number | null }> = [];
    const perStudentTotals = new Map<string, ReturnType<typeof aggregateTerm>>();
    const perStudentSemester = new Map<string, ReturnType<typeof aggregateSemester>>();

    for (const studentId of studentIds) {
      const forCard: ResultForCard[] = (byStudent.get(studentId) ?? []).map((r) => ({
        studentId,
        courseEnrollmentId: r.courseEnrollmentId,
        totalScore: num(r.totalScore),
        gradePoint: num(r.gradePoint),
        creditHours: num(r.creditHours),
        qualityPoints: num(r.qualityPoints),
        isPass: r.isPass,
      }));

      const term = aggregateTerm(forCard);
      perStudentTotals.set(studentId, term);
      averages.push({ studentId, average: term.overallAverage });

      if (period.periodType === 'SEMESTER') {
        perStudentSemester.set(studentId, aggregateSemester(forCard));
      }
    }

    const rankings = rankByAverage(averages);
    const skipped: string[] = [];
    let built = 0;

    for (const studentId of studentIds) {
      const studentResults = byStudent.get(studentId) ?? [];

      // A pupil with no submitted results has nothing to report on yet. Named
      // in the reply rather than silently given an empty card, because an
      // empty report card looks like a mistake to whoever receives it.
      if (studentResults.length === 0) {
        skipped.push(studentId);
        continue;
      }

      await this.buildOneCard({
        studentId,
        period,
        classGroupId,
        batchId: batch.id,
        classSize: studentIds.length,
        results: studentResults,
        marks,
        statsByOffering,
        term: perStudentTotals.get(studentId) as ReturnType<typeof aggregateTerm>,
        semester: perStudentSemester.get(studentId),
        ranking: rankings.get(studentId),
      });
      built++;
    }

    await this.prisma.reportCardBatch.update({
      where: { id: batch.id },
      data: { studentCount: built, status: 'DRAFT', reviewedById: null, reviewedAt: null },
    });

    return { batchId: batch.id, cards: built, skipped };
  }

  /**
   * One card, rebuilt from scratch.
   *
   * The lines are deleted and re-created rather than updated, because a
   * rebuild must be able to REMOVE a subject — a pupil who dropped a course
   * after the first build would otherwise keep it on their report forever.
   * The database allows this only while the card is DRAFT.
   */
  private async buildOneCard(input: {
    studentId: string;
    period: { id: string; levelId: string; periodType: 'TERM' | 'SEMESTER' };
    classGroupId: string;
    batchId: string;
    classSize: number;
    results: Array<Record<string, unknown>>;
    marks: Array<{
      courseEnrollmentId: string;
      assessmentComponentId: string;
      rawScore: Prisma.Decimal | null;
      specialCode: string | null;
    }>;
    statsByOffering: Map<string, { average: number | null; highest: number | null; size: number }>;
    term: ReturnType<typeof aggregateTerm>;
    semester?: ReturnType<typeof aggregateSemester>;
    ranking?: { position: number | null; tied: boolean };
  }): Promise<void> {
    const {
      studentId,
      period,
      classGroupId,
      batchId,
      classSize,
      results,
      marks,
      statsByOffering,
      term,
      semester,
      ranking,
    } = input;

    const cumulative =
      period.periodType === 'SEMESTER' && semester
        ? await this.cumulativeFor(studentId, period.id, semester)
        : null;

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.reportCard.findUnique({
        where: { studentId_academicPeriodId: { studentId, academicPeriodId: period.id } },
        select: { id: true, status: true },
      });

      if (existing && existing.status !== 'DRAFT') {
        throw new ProblemException(
          'STATE_INVALID',
          'One of these report cards is no longer a draft, so the batch cannot be rebuilt.',
        );
      }

      const card = await tx.reportCard.upsert({
        where: { studentId_academicPeriodId: { studentId, academicPeriodId: period.id } },
        create: {
          studentId,
          academicPeriodId: period.id,
          levelId: period.levelId,
          periodType: period.periodType,
          classGroupId,
          batchId,
          status: 'DRAFT',
          subjectsCount: term.subjectsCount,
          totalScoreSum: term.totalScoreSum,
          overallAverage: term.overallAverage,
          overallPosition: ranking?.position ?? null,
          positionTied: ranking?.tied ?? false,
          classSize,
          ...this.semesterColumns(period.periodType, semester, cumulative),
        },
        update: {
          classGroupId,
          batchId,
          subjectsCount: term.subjectsCount,
          totalScoreSum: term.totalScoreSum,
          overallAverage: term.overallAverage,
          overallPosition: ranking?.position ?? null,
          positionTied: ranking?.tied ?? false,
          classSize,
          ...this.semesterColumns(period.periodType, semester, cumulative),
        },
        select: { id: true },
      });

      // Rebuild the lines wholesale, so a dropped subject actually disappears.
      await tx.reportCardLine.deleteMany({ where: { reportCardId: card.id } });

      let sortOrder = 0;
      for (const raw of results) {
        const result = raw as {
          id: string;
          courseEnrollmentId: string;
          courseOfferingId: string;
          totalScore: Prisma.Decimal | null;
          gradeLabel: string | null;
          gradePoint: Prisma.Decimal | null;
          creditHours: Prisma.Decimal | null;
          qualityPoints: Prisma.Decimal | null;
          isPass: boolean | null;
          position: number | null;
          positionTied: boolean;
          teacherRemark: string | null;
          offering: {
            courseId: string;
            course: { code: string; name: string };
            teachers: Array<{ teacher: { user: { firstName: string; lastName: string } } }>;
            assessmentScheme: {
              components: Array<{
                id: string;
                code: string;
                name: string;
                componentGroup: string;
                weightPercent: Prisma.Decimal;
                maxRawScore: Prisma.Decimal;
              }>;
            } | null;
          };
        };

        const stats = statsByOffering.get(result.courseOfferingId);
        const teacher = result.offering.teachers[0]?.teacher.user;

        const line = await tx.reportCardLine.create({
          data: {
            reportCardId: card.id,
            courseResultId: result.id,
            courseOfferingId: result.courseOfferingId,
            courseId: result.offering.courseId,
            courseCode: result.offering.course.code,
            courseName: result.offering.course.name,
            teacherName: teacher ? `${teacher.firstName} ${teacher.lastName}` : null,
            creditHours: result.creditHours,
            totalScore: result.totalScore,
            gradeLabel: result.gradeLabel,
            gradePoint: result.gradePoint,
            qualityPoints: result.qualityPoints,
            isPass: result.isPass,
            position: result.position,
            positionTied: result.positionTied,
            classSize: stats?.size ?? 0,
            classAverage: stats?.average ?? null,
            classHighest: stats?.highest ?? null,
            teacherRemark: result.teacherRemark,
            sortOrder: sortOrder++,
          },
          select: { id: true },
        });

        const components = result.offering.assessmentScheme?.components ?? [];
        const markByComponent = new Map(
          marks
            .filter((m) => m.courseEnrollmentId === result.courseEnrollmentId)
            .map((m) => [m.assessmentComponentId, m]),
        );

        for (const component of components) {
          const mark = markByComponent.get(component.id);
          const raw = mark?.rawScore ?? null;

          // The weighted contribution, frozen. Without it the card says 70 and
          // cannot say how it got there.
          const weighted =
            raw === null
              ? null
              : new Prisma.Decimal(raw)
                  .div(component.maxRawScore)
                  .mul(component.weightPercent)
                  .toDecimalPlaces(2);

          await tx.reportCardLineComponent.create({
            data: {
              reportCardLineId: line.id,
              componentCode: component.code,
              componentName: component.name,
              componentGroup: component.componentGroup as 'CONTINUOUS_ASSESSMENT' | 'EXAMINATION',
              weightPercent: component.weightPercent,
              maxRawScore: component.maxRawScore,
              rawScore: raw,
              specialCode: (mark?.specialCode ?? null) as never,
              weightedScore: weighted,
            },
          });
        }
      }
    });
  }

  /** Per-offering class statistics, computed once for the whole cohort. */
  private offeringStatistics(
    results: Array<{ courseOfferingId: string; totalScore: Prisma.Decimal | null }>,
  ): Map<string, { average: number | null; highest: number | null; size: number }> {
    const scoresByOffering = new Map<string, number[]>();
    const sizeByOffering = new Map<string, number>();

    for (const result of results) {
      sizeByOffering.set(
        result.courseOfferingId,
        (sizeByOffering.get(result.courseOfferingId) ?? 0) + 1,
      );
      const score = num(result.totalScore);
      if (score === null) continue;
      const list = scoresByOffering.get(result.courseOfferingId) ?? [];
      list.push(score);
      scoresByOffering.set(result.courseOfferingId, list);
    }

    const stats = new Map<string, { average: number | null; highest: number | null; size: number }>();
    for (const [offeringId, size] of sizeByOffering) {
      const scores = scoresByOffering.get(offeringId) ?? [];
      stats.set(offeringId, {
        average: classAverageFor(scores),
        // Suppressed in a very small class: the top mark would identify one
        // child to every other parent reading the report.
        highest: classHighestFor(scores),
        size,
      });
    }
    return stats;
  }

  /**
   * Cumulative credits and quality points from every earlier published card.
   *
   * Read from REPORT CARDS rather than recomputed from results, because a CGPA
   * must be the sum of what was actually published. Recomputing from live
   * results would let an amended earlier term silently restate a CGPA that
   * appeared on a report already issued.
   */
  private async cumulativeFor(
    studentId: string,
    academicPeriodId: string,
    semester: ReturnType<typeof aggregateSemester>,
  ): Promise<ReturnType<typeof accumulate>> {
    const prior = await this.prisma.reportCard.findMany({
      where: {
        studentId,
        periodType: 'SEMESTER',
        status: 'PUBLISHED',
        academicPeriodId: { not: academicPeriodId },
      },
      select: { semesterCreditsAttempted: true, semesterQualityPoints: true },
    });

    const priorCredits = prior.reduce((sum, c) => sum + (num(c.semesterCreditsAttempted) ?? 0), 0);
    const priorPoints = prior.reduce((sum, c) => sum + (num(c.semesterQualityPoints) ?? 0), 0);

    return accumulate(priorCredits, priorPoints, semester);
  }

  /** Null on a TERM card: the CHECK constraints refuse anything else. */
  private semesterColumns(
    periodType: 'TERM' | 'SEMESTER',
    semester: ReturnType<typeof aggregateSemester> | undefined,
    cumulative: ReturnType<typeof accumulate> | null,
  ): Record<string, number | null> {
    if (periodType !== 'SEMESTER' || !semester || !cumulative) {
      return {
        semesterCreditsAttempted: null,
        semesterCreditsEarned: null,
        semesterQualityPoints: null,
        semesterGpa: null,
        cumulativeCredits: null,
        cumulativeQualityPoints: null,
        cgpa: null,
      };
    }

    return {
      semesterCreditsAttempted: semester.creditsAttempted,
      semesterCreditsEarned: semester.creditsEarned,
      semesterQualityPoints: semester.qualityPoints,
      semesterGpa: semester.gpa,
      cumulativeCredits: cumulative.cumulativeCredits,
      cumulativeQualityPoints: cumulative.cumulativeQualityPoints,
      cgpa: cumulative.cgpa,
    };
  }

  // ── Review and publish ────────────────────────────────────────────────────

  async reviewBatch(
    scope: AccessScope,
    batchId: string,
    reviewedById: string,
  ): Promise<ReportCardBatch> {
    this.requireInstitutionScope(scope);
    const batch = await this.loadBatch(batchId);

    if (batch.status !== 'DRAFT') {
      throw new ProblemException(
        'STATE_INVALID',
        'These report cards have already been reviewed.',
      );
    }
    if (batch.studentCount === 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'There are no report cards in this batch to review.',
      );
    }

    const reviewedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      await tx.reportCard.updateMany({
        where: { batchId, status: 'DRAFT' },
        data: { status: 'ADMIN_REVIEWED', reviewedById, reviewedAt },
      });

      return tx.reportCardBatch.update({
        where: { id: batchId },
        data: { status: 'ADMIN_REVIEWED', reviewedById, reviewedAt },
      });
    });
  }

  /**
   * Publishing. The moment a parent can see it.
   *
   * REVIEW MUST HAVE HAPPENED FIRST, and by someone. Publishing straight from
   * draft would make the review step decorative, and the review step is the
   * only thing standing between a mis-keyed mark and every parent in the class.
   *
   * The database does the rest: a trigger freezes each card on publication and
   * locks the results behind it, so nothing here has to remember to.
   */
  async publishBatch(
    scope: AccessScope,
    batchId: string,
    publishedById: string,
  ): Promise<{ published: number }> {
    this.requireInstitutionScope(scope);
    const batch = await this.loadBatch(batchId);

    if (batch.status === 'PUBLISHED') {
      throw new ProblemException('STATE_INVALID', 'These report cards are already published.');
    }
    if (batch.status !== 'ADMIN_REVIEWED') {
      throw new ProblemException(
        'STATE_INVALID',
        'These report cards have not been reviewed yet, so they cannot be published.',
      );
    }

    // A second pair of eyes. Publishing your own review defeats the point of
    // having one.
    if (batch.reviewedById === publishedById) {
      throw new ProblemException(
        'PERMISSION_DENIED',
        'Report cards must be published by someone other than the person who reviewed them.',
      );
    }

    const publishedAt = new Date();

    return this.prisma.$transaction(async (tx) => {
      const cards = await tx.reportCard.findMany({
        where: { batchId, status: 'ADMIN_REVIEWED' },
        select: { id: true },
      });

      // One at a time, so the per-card freeze trigger and the result-locking
      // trigger both run for every card.
      for (const card of cards) {
        await tx.reportCard.update({
          where: { id: card.id },
          data: { status: 'PUBLISHED', publishedById, publishedAt },
        });
      }

      await tx.reportCardBatch.update({
        where: { id: batchId },
        data: { status: 'PUBLISHED', publishedById, publishedAt },
      });

      return { published: cards.length };
    });
  }

  async signOff(
    batchId: string,
    signerRole: 'CLASS_TEACHER' | 'HEAD_OF_DEPARTMENT' | 'HEAD_OF_SCHOOL' | 'DEAN' | 'REGISTRAR',
    signerUserId: string,
    remark?: string,
  ): Promise<{ signed: true }> {
    await this.loadBatch(batchId);

    try {
      await this.prisma.reportCardSignoff.create({
        data: { reportCardBatchId: batchId, signerRole, signerUserId, remark: remark ?? null },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ProblemException(
          'STATE_INVALID',
          'Someone has already signed these report cards in that capacity.',
        );
      }
      throw error;
    }

    return { signed: true };
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /** Administrators: any card in the institution, at any status. */
  async readAsAdmin(scope: AccessScope, cardId: string): Promise<unknown> {
    this.requireInstitutionScope(scope);
    return this.loadCard(cardId, { publishedOnly: false });
  }

  async listForBatch(scope: AccessScope, batchId: string): Promise<ReportCard[]> {
    this.requireInstitutionScope(scope);
    await this.loadBatch(batchId);

    return this.prisma.reportCard.findMany({
      where: { batchId },
      orderBy: [{ overallPosition: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /**
   * A student's own cards. PUBLISHED ONLY.
   *
   * The draft layer moves while teachers work and administrators review. A
   * student seeing a draft would be reading a number that is not yet the
   * school's position, and would reasonably treat it as one.
   */
  async listOwn(scope: AccessScope, studentUserId: string): Promise<ReportCard[]> {
    if (scope.condition !== 'SELF') {
      throw ProblemException.permissionDenied('read report cards this way');
    }

    const student = await this.prisma.student.findFirst({
      where: { userId: studentUserId, deletedAt: null },
      select: { id: true },
    });
    if (!student) return [];

    return this.prisma.reportCard.findMany({
      where: { studentId: student.id, status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * A parent's linked child's cards. PUBLISHED ONLY, and only for a child
   * this caller is actually linked to.
   *
   * TWO INDEPENDENT CHECKS, both required (§3.5). The id must appear in
   * `scope.linkedStudentIds`, which the guard resolved from ACTIVE guardian
   * links, AND the query is filtered by it. Either alone would be a bug: the
   * check without the filter is an unscoped query, and the filter without the
   * check trusts a caller-supplied id.
   */
  async listForChild(scope: AccessScope, studentId: string): Promise<ReportCard[]> {
    if (scope.condition !== 'LINKED_CHILD') {
      throw ProblemException.permissionDenied('read report cards this way');
    }

    if (!scope.linkedStudentIds.includes(studentId)) {
      // NOT_FOUND, never FORBIDDEN: a 403 here would confirm that a given
      // student id is real, which over enough requests enumerates children.
      throw ProblemException.notFound('That pupil');
    }

    // studentId has just been proven to be one of the linked children, so
    // filtering by it IS the scoped filter — no post-query sieve needed.
    return this.prisma.reportCard.findMany({
      where: { studentId, status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** One card in full, for a parent or student. PUBLISHED only. */
  async readOwnCard(
    scope: AccessScope,
    cardId: string,
    viewerUserId: string,
  ): Promise<unknown> {
    const allowedStudentIds = await this.readableStudentIds(scope, viewerUserId);
    if (allowedStudentIds.length === 0) throw ProblemException.notFound('That report card');

    const card = await this.loadCard(cardId, { publishedOnly: true });
    if (!allowedStudentIds.includes((card as { studentId: string }).studentId)) {
      throw ProblemException.notFound('That report card');
    }
    return card;
  }

  private async readableStudentIds(
    scope: AccessScope,
    viewerUserId: string,
  ): Promise<string[]> {
    if (scope.condition === 'LINKED_CHILD') return [...scope.linkedStudentIds];

    if (scope.condition === 'SELF') {
      const student = await this.prisma.student.findFirst({
        where: { userId: viewerUserId, deletedAt: null },
        select: { id: true },
      });
      return student ? [student.id] : [];
    }

    throw ProblemException.permissionDenied('read report cards this way');
  }

  // ── Shared ────────────────────────────────────────────────────────────────

  private async loadCard(cardId: string, options: { publishedOnly: boolean }): Promise<unknown> {
    const card = await this.prisma.reportCard.findUnique({
      where: { id: cardId },
      include: {
        student: {
          select: {
            admissionNumber: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
        lines: {
          orderBy: { sortOrder: 'asc' },
          include: { components: true },
        },
      },
    });

    if (!card) throw ProblemException.notFound('That report card');

    // Same response whether it is missing or merely unpublished, so the
    // existence of a draft card cannot be inferred by a parent probing ids.
    if (options.publishedOnly && card.status !== 'PUBLISHED') {
      throw ProblemException.notFound('That report card');
    }

    return card;
  }

  private async loadBatch(batchId: string): Promise<ReportCardBatch> {
    const batch = await this.prisma.reportCardBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw ProblemException.notFound('That report card batch');
    return batch;
  }

  /**
   * Defence in depth. The routes here declare ANY_IN_SCOPE, but a future edit
   * that changed a decorator should not silently widen what the data layer
   * will do.
   */
  private requireInstitutionScope(scope: AccessScope): void {
    if (scope.condition !== 'ANY_IN_SCOPE') {
      throw ProblemException.permissionDenied('manage report cards');
    }
  }
}
