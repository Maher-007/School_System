/**
 * Attendance — 01-database-schema.md §10, 02-api-surface.md §11.
 *
 * This is the first repository governed by ASSIGNED, and the scoping is the
 * whole point: a teacher may take the register for classes they actually
 * teach, and for nothing else. The list of offerings comes from
 * `scope.assignedOfferingIds`, resolved by the guard from live assignments —
 * never from a parameter the caller supplied.
 *
 * An empty list yields NOTHING rather than everything, which is the failure
 * direction that matters: a teacher with no assignments sees no registers,
 * not every register in the school.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type ClassSession } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type {
  CreateSessionInput,
  ListSessionsQuery,
  SubmitRegisterInput,
} from './dto/attendance.dto';

export interface RegisterEntry {
  studentId: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
  courseEnrollmentId: string;
  status: string | null;
  minutesLate: number | null;
  excuseNote: string | null;
  version: number | null;
}

@Injectable()
export class AttendanceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listSessions(scope: AccessScope, query: ListSessionsQuery): Promise<ClassSession[]> {
    const offeringIds = this.assignedOfferings(scope);
    if (offeringIds.length === 0) return [];

    const where: Prisma.ClassSessionWhereInput = {
      courseOfferingId: { in: offeringIds },
      ...(query.date ? { sessionDate: new Date(query.date) } : {}),
      ...(query.from || query.to
        ? {
            sessionDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
      ...(query.pending ? { attendanceSubmittedAt: null, status: { not: 'CANCELLED' } } : {}),
    };

    return this.prisma.classSession.findMany({
      where,
      orderBy: [{ sessionDate: 'asc' }, { startTime: 'asc' }],
    });
  }

  async createSession(scope: AccessScope, input: CreateSessionInput): Promise<ClassSession> {
    this.requireAssignedOffering(scope, input.courseOfferingId);

    const offering = await this.prisma.courseOffering.findUnique({
      where: { id: input.courseOfferingId },
      select: { id: true, academicPeriodId: true, status: true },
    });

    if (!offering) throw ProblemException.notFound('That course offering');
    if (offering.status === 'CANCELLED') {
      throw new ProblemException('STATE_INVALID', 'That course offering has been cancelled.');
    }

    return this.prisma.classSession.create({
      data: {
        courseOfferingId: offering.id,
        academicPeriodId: offering.academicPeriodId,
        sessionDate: new Date(input.sessionDate),
        startTime: new Date(`1970-01-01T${input.startTime}:00Z`),
        endTime: new Date(`1970-01-01T${input.endTime}:00Z`),
        status: 'HELD',
      },
    });
  }

  /**
   * The roster for one lesson, with any marks already recorded.
   *
   * Dropped enrollments are excluded: a pupil who left the subject should not
   * appear on the register at all, rather than appearing and being marked absent
   * every week.
   */
  async getRegister(
    scope: AccessScope,
    sessionId: string,
  ): Promise<{ session: ClassSession; entries: RegisterEntry[] }> {
    const session = await this.findSessionInScope(scope, sessionId);

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        courseOfferingId: session.courseOfferingId,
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

    const records = await this.prisma.studentAttendanceRecord.findMany({
      where: { classSessionId: sessionId },
      select: {
        studentId: true,
        status: true,
        minutesLate: true,
        excuseNote: true,
        version: true,
      },
    });

    const byStudent = new Map(records.map((r) => [r.studentId, r]));

    const entries = enrollments
      .map((enrollment) => {
        const existing = byStudent.get(enrollment.studentId);
        return {
          studentId: enrollment.studentId,
          firstName: enrollment.student.user.firstName,
          lastName: enrollment.student.user.lastName,
          admissionNumber: enrollment.student.admissionNumber,
          courseEnrollmentId: enrollment.id,
          status: existing?.status ?? null,
          minutesLate: existing?.minutesLate ?? null,
          excuseNote: existing?.excuseNote ?? null,
          version: existing?.version ?? null,
        };
      })
      .sort((a, b) => a.lastName.localeCompare(b.lastName));

    return { session, entries };
  }

  /**
   * Records the whole register in one transaction.
   *
   * All-or-nothing deliberately: a half-saved register is worse than an
   * unsaved one, because the teacher has no way to tell which pupils were
   * recorded without reading every row back.
   */
  async submitRegister(
    scope: AccessScope,
    sessionId: string,
    input: SubmitRegisterInput,
    recordedById: string,
  ): Promise<{ recorded: number }> {
    const session = await this.findSessionInScope(scope, sessionId);

    if (session.status === 'CANCELLED') {
      throw new ProblemException(
        'STATE_INVALID',
        'That lesson was cancelled, so attendance cannot be recorded for it.',
      );
    }

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        courseOfferingId: session.courseOfferingId,
        status: { in: ['REGISTERED', 'COMPLETED'] },
      },
      select: { id: true, studentId: true },
    });

    const enrollmentByStudent = new Map(enrollments.map((e) => [e.studentId, e.id]));

    // Reject the whole submission if it names anyone not on the roster, rather
    // than silently dropping them — the teacher would never know.
    const strangers = input.marks.filter((m) => !enrollmentByStudent.has(m.studentId));
    if (strangers.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${strangers.length} pupil(s) in this register are not enrolled in this subject.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      for (const mark of input.marks) {
        const courseEnrollmentId = enrollmentByStudent.get(mark.studentId);
        if (!courseEnrollmentId) continue;

        const data = {
          status: mark.status,
          minutesLate: mark.minutesLate ?? null,
          excuseNote: mark.excuseNote ?? null,
          updatedById: recordedById,
        };

        await tx.studentAttendanceRecord.upsert({
          where: {
            classSessionId_studentId: { classSessionId: sessionId, studentId: mark.studentId },
          },
          create: {
            classSessionId: sessionId,
            courseEnrollmentId,
            studentId: mark.studentId,
            sessionDate: session.sessionDate,
            academicPeriodId: session.academicPeriodId,
            recordedById,
            ...data,
          },
          update: { ...data, version: { increment: 1 } },
        });
      }

      await tx.classSession.update({
        where: { id: sessionId },
        data: { attendanceSubmittedAt: new Date(), attendanceSubmittedById: recordedById },
      });
    });

    return { recorded: input.marks.length };
  }

  // ── Scoping ────────────────────────────────────────────────────────────────

  private assignedOfferings(scope: AccessScope): string[] {
    return [...scope.assignedOfferingIds];
  }

  private requireAssignedOffering(scope: AccessScope, offeringId: string): void {
    if (scope.assignedOfferingIds.includes(offeringId)) return;

    // NOT_FOUND rather than FORBIDDEN: a 403 would confirm the offering exists
    // and, over enough requests, map the whole timetable (API §4.2.3).
    throw ProblemException.notFound('That lesson');
  }

  private async findSessionInScope(scope: AccessScope, sessionId: string): Promise<ClassSession> {
    const session = await this.prisma.classSession.findUnique({ where: { id: sessionId } });
    if (!session) throw ProblemException.notFound('That lesson');

    this.requireAssignedOffering(scope, session.courseOfferingId);
    return session;
  }
}
