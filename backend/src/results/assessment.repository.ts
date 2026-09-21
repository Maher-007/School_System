/**
 * Assessment schemes — the weightings, as configuration rather than code.
 *
 * Scoped ANY_IN_SCOPE and held by administrators. A teacher marks against a
 * scheme; deciding that the exam is worth 70% is somebody else's job, and the
 * separation is the point: a teacher who could re-weight the scheme could
 * change a pupil's grade without touching a single mark.
 *
 * GRADING SCALES ARE NOT MANAGED HERE. `grading_scales.manage` requires a
 * fresh step-up challenge, and no step-up endpoint exists yet, so a route for
 * it would be unreachable by construction. The scales ship as seeded
 * configuration until that lands.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type AssessmentScheme } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { AttachSchemeInput, CreateSchemeInput } from './dto/results.dto';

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
}
