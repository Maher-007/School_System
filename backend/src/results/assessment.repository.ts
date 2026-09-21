/**
 * Assessment schemes — the weightings, as configuration rather than code.
 *
 * Scoped ANY_IN_SCOPE and held by administrators. A teacher marks against a
 * scheme; deciding that the exam is worth 70% is somebody else's job, and the
 * separation is the point: a teacher who could re-weight the scheme could
 * change a pupil's grade without touching a single mark.
 *
 * GRADING SCALES ARE MANAGED HERE TOO, behind `grading_scales.manage`, which
 * is SUPERADMIN-only and requires a fresh step-up challenge. Changing how
 * scores become grades is the single most retroactive act in the system: it
 * restates every result the scale has ever graded. Holding the role is not
 * enough — the caller has to prove, in the last ten minutes, that they are
 * still the person who holds it.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type AssessmentScheme } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AttachSchemeInput,
  CreateGradingScaleInput,
  CreateSchemeInput,
} from './dto/results.dto';

@Injectable()
export class AssessmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listSchemes(_scope: AccessScope): Promise<AssessmentScheme[]> {
    return this.prisma.assessmentScheme.findMany({
      orderBy: [{ levelId: 'asc' }, { name: 'asc' }],
      include: { components: { orderBy: { sortOrder: 'asc' } } },
    });
  }

  /**
   * Creates the scheme and its components together, then activates it.
   *
   * ONE TRANSACTION, because the weights-sum-to-100 rule is a property of the
   * whole scheme. The database states it as a DEFERRABLE constraint trigger,
   * so the components may be inserted one at a time and the total is checked
   * once, at commit — which is the only moment at which "sums to 100" is a
   * meaningful question to ask.
   */
  async createScheme(
    _scope: AccessScope,
    input: CreateSchemeInput,
  ): Promise<AssessmentScheme> {
    if (input.courseId && !input.levelId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'A course-specific scheme must also name the level the course belongs to.',
      );
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const scheme = await tx.assessmentScheme.create({
          data: {
            name: input.name,
            levelId: input.levelId ?? null,
            courseId: input.courseId ?? null,
            isDefault: input.isDefault ?? false,
            status: 'DRAFT',
            components: {
              create: input.components.map((component, index) => ({
                code: component.code,
                name: component.name,
                componentGroup: component.componentGroup,
                weightPercent: component.weightPercent,
                maxRawScore: component.maxRawScore,
                isRequired: component.isRequired ?? true,
                sortOrder: index,
              })),
            },
          },
        });

        // DRAFT while the components go in, ACTIVE once they are all there.
        // Creating it ACTIVE would ask the database to check a total that does
        // not exist yet.
        return tx.assessmentScheme.update({
          where: { id: scheme.id },
          data: { status: 'ACTIVE' },
          include: { components: { orderBy: { sortOrder: 'asc' } } },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002' &&
        String(error.meta?.target ?? '').includes('one_default_per_scope')
      ) {
        throw new ProblemException(
          'STATE_INVALID',
          'There is already a default marking scheme for that level and course.',
        );
      }
      throw error;
    }
  }

  /**
   * Attaches a scheme and a scale to an offering — the SNAPSHOT that fixes how
   * this subject will be marked and graded this term.
   *
   * Refused once marks exist. Re-pointing an offering at a different scheme
   * afterwards would restate every total already computed from the old one,
   * retroactively and without a trace.
   */
  async attachToOffering(
    _scope: AccessScope,
    offeringId: string,
    input: AttachSchemeInput,
  ): Promise<{ courseOfferingId: string; assessmentSchemeId: string; gradingScaleId: string }> {
    const offering = await this.prisma.courseOffering.findUnique({
      where: { id: offeringId },
      select: { id: true, levelId: true, courseId: true },
    });
    if (!offering) throw ProblemException.notFound('That subject');

    const [scheme, scale, markCount] = await Promise.all([
      this.prisma.assessmentScheme.findUnique({
        where: { id: input.assessmentSchemeId },
        select: { id: true, status: true, levelId: true, courseId: true },
      }),
      this.prisma.gradingScale.findUnique({
        where: { id: input.gradingScaleId },
        select: { id: true, status: true, levelId: true },
      }),
      this.prisma.mark.count({ where: { courseOfferingId: offeringId } }),
    ]);

    if (!scheme) throw ProblemException.notFound('That marking scheme');
    if (!scale) throw ProblemException.notFound('That grading scale');

    if (markCount > 0) {
      throw new ProblemException(
        'STATE_INVALID',
        'Marks have already been entered for this subject, so its marking scheme cannot be changed.',
      );
    }

    if (scheme.status !== 'ACTIVE' || scale.status !== 'ACTIVE') {
      throw new ProblemException(
        'STATE_INVALID',
        'A marking scheme and grading scale must both be active before they can be used.',
      );
    }

    // A scheme or scale restricted to another level would grade this subject
    // on somebody else's rules — SHS bands applied to a University course.
    if (scheme.levelId !== null && scheme.levelId !== offering.levelId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That marking scheme belongs to a different level.',
      );
    }
    if (scheme.courseId !== null && scheme.courseId !== offering.courseId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That marking scheme belongs to a different course.',
      );
    }
    if (scale.levelId !== null && scale.levelId !== offering.levelId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That grading scale belongs to a different level.',
      );
    }

    await this.prisma.courseOffering.update({
      where: { id: offeringId },
      data: { assessmentSchemeId: scheme.id, gradingScaleId: scale.id },
    });

    return {
      courseOfferingId: offeringId,
      assessmentSchemeId: scheme.id,
      gradingScaleId: scale.id,
    };
  }

  async listGradingScales(_scope: AccessScope): Promise<unknown[]> {
    return this.prisma.gradingScale.findMany({
      orderBy: [{ levelId: 'asc' }, { name: 'asc' }],
      include: { bands: { orderBy: { sortOrder: 'asc' } } },
    });
  }

  /**
   * Creates a grading scale and its bands, then activates it.
   *
   * DRAFT while the bands go in, ACTIVE afterwards. The completeness trigger
   * checks the bands at the moment of activation, so creating it ACTIVE would
   * ask the database to verify a scale that has none yet.
   *
   * There is no update method, and that is the design. A scale in use is
   * immutable — editing "A1 starts at 80" to 75 would restate report cards
   * already in parents' hands. Corrections create a NEW VERSION, and old
   * results keep pointing at the old scale.
   */
  async createGradingScale(
    _scope: AccessScope,
    input: CreateGradingScaleInput,
    createdById: string,
  ): Promise<unknown> {
    if (input.supersedesId) {
      const previous = await this.prisma.gradingScale.findUnique({
        where: { id: input.supersedesId },
        select: { id: true, scaleType: true },
      });
      if (!previous) throw ProblemException.notFound('That grading scale');
      if (previous.scaleType !== input.scaleType) {
        throw new ProblemException(
          'UNPROCESSABLE',
          'A new version of a scale must be of the same type as the one it replaces.',
        );
      }
    }

    const sorted = [...input.bands].sort((a, b) => b.minScore - a.minScore);

    try {
      const scale = await this.prisma.gradingScale.create({
        data: {
          name: input.name,
          levelId: input.levelId ?? null,
          scaleType: input.scaleType,
          passMark: input.passMark,
          scoreDecimals: input.scoreDecimals ?? 0,
          description: input.description ?? null,
          supersedesId: input.supersedesId ?? null,
          version: input.supersedesId ? await this.nextVersion(input.supersedesId) : 1,
          createdById,
          bands: {
            // No scaleType: it is half of the composite foreign key, so the
            // band inherits it from the scale and cannot contradict it.
            create: sorted.map((band, index) => ({
              minScore: band.minScore,
              gradeLabel: band.gradeLabel,
              gradePoint: band.gradePoint ?? null,
              interpretation: band.interpretation ?? null,
              isPass: band.isPass,
              sortOrder: index,
            })),
          },
        },
        select: { id: true },
      });

      // Retire the scale this one replaces, so nothing new is graded on it
      // while everything already graded keeps pointing at it.
      if (input.supersedesId) {
        await this.prisma.gradingScale.update({
          where: { id: input.supersedesId },
          data: { status: 'RETIRED' },
        });
      }

      return this.prisma.gradingScale.update({
        where: { id: scale.id },
        data: { status: 'ACTIVE' },
        include: { bands: { orderBy: { sortOrder: 'asc' } } },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ProblemException(
          'STATE_INVALID',
          'That scale already has a band with the same score or label.',
        );
      }
      throw error;
    }
  }

  private async nextVersion(supersedesId: string): Promise<number> {
    const previous = await this.prisma.gradingScale.findUniqueOrThrow({
      where: { id: supersedesId },
      select: { version: true },
    });
    return previous.version + 1;
  }
}
