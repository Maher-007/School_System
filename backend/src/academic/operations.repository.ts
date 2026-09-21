/**
 * The operational surface: levels, offerings, teachers, enrolments, pupils.
 *
 * Everything here is ANY_IN_SCOPE administrative work. It is the layer that
 * was missing — attendance, marks, results and report cards all existed and
 * all depended on rows that could only be created by hand against the
 * database.
 *
 * The recurring job in this file is TRANSLATING A CONSTRAINT INTO A SENTENCE.
 * The database already refuses a semester under a term level, a teacher who is
 * not staff, a second live assignment, the same course twice at once. Each of
 * those arrives as a trigger or a partial index and would surface as a bare
 * violation; the checks below catch the common ones first so the reply names
 * the actual problem. The database check stays regardless — this layer is a
 * better message, never the guarantee.
 */

import { Injectable } from '@nestjs/common';
import { Prisma, type ClassGroupEnrollment, type CourseOffering, type Level } from '@prisma/client';
import type { AccessScope } from '../auth/access-scope';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type {
  AddToClassInput,
  AssignTeacherInput,
  CreateLevelInput,
  CreateOfferingInput,
  CreateStudentInput,
  DropEnrollmentInput,
  EnrolStudentsInput,
  ListOfferingsQuery,
  ListStudentsQuery,
  UpdateLevelInput,
  UpdateStudentInput,
} from './dto/operations.dto';

@Injectable()
export class OperationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ── Levels ────────────────────────────────────────────────────────────────

  async listLevels(_scope: AccessScope): Promise<Level[]> {
    return this.prisma.level.findMany({ orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] });
  }

  async createLevel(scope: AccessScope, input: CreateLevelInput): Promise<Level> {
    this.requireInstitutionScope(scope);

    try {
      return await this.prisma.level.create({
        data: {
          code: input.code,
          name: input.name,
          periodType: input.periodType,
          periodsPerYear: input.periodsPerYear,
          sortOrder: input.sortOrder ?? 0,
        },
      });
    } catch (error) {
      throw this.translate(error, {
        unique: `A level with the code ${input.code} already exists.`,
      });
    }
  }

  /**
   * `periodType` cannot be changed, and is not in the update shape at all.
   *
   * Composite foreign keys carry it down to courses, offerings, sessions and
   * report cards (§3.1), so switching a level from terms to semesters would
   * orphan everything beneath it. The right move is a new level.
   */
  async updateLevel(scope: AccessScope, id: string, input: UpdateLevelInput): Promise<Level> {
    this.requireInstitutionScope(scope);

    const level = await this.prisma.level.findUnique({ where: { id }, select: { id: true } });
    if (!level) throw ProblemException.notFound('That level');

    return this.prisma.level.update({ where: { id }, data: input });
  }

  // ── Course offerings ──────────────────────────────────────────────────────

  async listOfferings(
    _scope: AccessScope,
    query: ListOfferingsQuery,
  ): Promise<CourseOffering[]> {
    return this.prisma.courseOffering.findMany({
      where: {
        ...(query.academicPeriodId ? { academicPeriodId: query.academicPeriodId } : {}),
        ...(query.courseId ? { courseId: query.courseId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: {
        course: { select: { code: true, name: true } },
        _count: { select: { enrollments: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Opens a subject for one term.
   *
   * The level and period type are DERIVED from the period rather than accepted
   * from the caller. They exist on the row only to feed the composite keys
   * that stop an offering claiming a period belonging to another level — a
   * caller who could set them could defeat the thing they are there for.
   */
  async createOffering(
    scope: AccessScope,
    input: CreateOfferingInput,
  ): Promise<CourseOffering> {
    this.requireInstitutionScope(scope);

    const [period, course] = await Promise.all([
      this.prisma.academicPeriod.findUnique({
        where: { id: input.academicPeriodId },
        select: { id: true, levelId: true, periodType: true, status: true },
      }),
      this.prisma.course.findUnique({
        where: { id: input.courseId },
        select: { id: true, levelId: true, code: true, defaultCreditHours: true },
      }),
    ]);

    if (!period) throw ProblemException.notFound('That term');
    if (!course) throw ProblemException.notFound('That course');

    if (course.levelId !== period.levelId) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${course.code} belongs to a different level than that term does.`,
      );
    }

    if (period.status === 'CLOSED') {
      throw new ProblemException(
        'STATE_INVALID',
        'That term is closed, so a new subject cannot be opened in it.',
      );
    }

    // Required exactly when the level runs semesters, by CHECK. Falling back
    // to the catalogue default means the common case needs no thought and the
    // uncommon one is still explicit.
    const creditHours =
      input.creditHours ??
      (period.periodType === 'SEMESTER' ? Number(course.defaultCreditHours ?? 0) || null : null);

    if (period.periodType === 'SEMESTER' && creditHours === null) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'This level runs semesters, so the subject needs its credit hours. The course has no default to fall back on.',
      );
    }

    try {
      return await this.prisma.courseOffering.create({
        data: {
          academicPeriodId: period.id,
          levelId: period.levelId,
          periodType: period.periodType,
          courseId: course.id,
          sectionCode: input.sectionCode ?? 'A',
          displayName: input.displayName ?? null,
          periodsPerWeek: input.periodsPerWeek,
          sessionLength: input.sessionLength ?? 1,
          creditHours,
          maxEnrollment: input.maxEnrollment ?? null,
          status: 'ACTIVE',
        },
      });
    } catch (error) {
      throw this.translate(error, {
        unique: `${course.code} already has a section ${input.sectionCode ?? 'A'} in that term.`,
      });
    }
  }

  // ── Teacher assignments ───────────────────────────────────────────────────

  /**
   * Puts a teacher in front of a subject.
   *
   * This is what grants ASSIGNED scope: from the next request, that teacher
   * can take the register and enter marks for this offering and nothing else.
   */
  async assignTeacher(
    scope: AccessScope,
    offeringId: string,
    input: AssignTeacherInput,
    assignedById: string,
  ): Promise<{ assignmentId: string }> {
    this.requireInstitutionScope(scope);

    const offering = await this.prisma.courseOffering.findUnique({
      where: { id: offeringId },
      select: { id: true, status: true },
    });
    if (!offering) throw ProblemException.notFound('That subject');
    if (offering.status === 'CANCELLED') {
      throw new ProblemException('STATE_INVALID', 'That subject has been cancelled.');
    }

    // A trigger enforces this too. Checked here so the reply says "not a staff
    // member" rather than surfacing a constraint name.
    const staff = await this.prisma.staffProfile.findUnique({
      where: { userId: input.teacherUserId },
      select: { userId: true, employmentStatus: true },
    });
    if (!staff) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That person is not a member of staff, so they cannot be given a class.',
      );
    }
    if (staff.employmentStatus !== 'ACTIVE') {
      throw new ProblemException(
        'UNPROCESSABLE',
        'That member of staff is not currently active.',
      );
    }

    try {
      const row = await this.prisma.courseOfferingTeacher.create({
        data: {
          courseOfferingId: offeringId,
          teacherUserId: input.teacherUserId,
          role: input.role ?? 'LEAD',
          assignedById,
        },
        select: { id: true },
      });
      return { assignmentId: row.id };
    } catch (error) {
      throw this.translate(error, {
        unique: 'That teacher already has this subject.',
      });
    }
  }

  /**
   * Ends an assignment rather than deleting it.
   *
   * Marking rights stop on the next request; the record of who taught what
   * survives, which is the only thing that can answer a question about a mark
   * entered two terms ago.
   */
  async unassignTeacher(
    scope: AccessScope,
    offeringId: string,
    assignmentId: string,
  ): Promise<{ ended: true }> {
    this.requireInstitutionScope(scope);

    const assignment = await this.prisma.courseOfferingTeacher.findFirst({
      where: { id: assignmentId, courseOfferingId: offeringId },
      select: { id: true, unassignedAt: true },
    });
    if (!assignment) throw ProblemException.notFound('That assignment');

    if (assignment.unassignedAt) {
      throw new ProblemException('STATE_INVALID', 'That assignment has already ended.');
    }

    await this.prisma.courseOfferingTeacher.update({
      where: { id: assignmentId },
      data: { unassignedAt: new Date() },
    });

    return { ended: true };
  }

  // ── Course enrolments ─────────────────────────────────────────────────────

  /**
   * Enrols a list of pupils at once, all or nothing.
   *
   * A class is enrolled together, so a partial success would leave an
   * administrator comparing two lists to find who was missed.
   */
  async enrolStudents(
    scope: AccessScope,
    offeringId: string,
    input: EnrolStudentsInput,
    registeredById: string,
  ): Promise<{ enrolled: number; alreadyEnrolled: number }> {
    this.requireInstitutionScope(scope);

    const offering = await this.prisma.courseOffering.findUnique({
      where: { id: offeringId },
      select: {
        id: true,
        levelId: true,
        academicPeriodId: true,
        courseId: true,
        status: true,
        maxEnrollment: true,
        _count: { select: { enrollments: { where: { status: { not: 'DROPPED' } } } } },
      },
    });
    if (!offering) throw ProblemException.notFound('That subject');

    if (offering.status === 'CANCELLED' || offering.status === 'CLOSED') {
      throw new ProblemException(
        'STATE_INVALID',
        'That subject is no longer open for enrolment.',
      );
    }

    const students = await this.prisma.student.findMany({
      where: { id: { in: input.studentIds }, deletedAt: null },
      select: { id: true, currentLevelId: true, status: true, admissionNumber: true },
    });

    const missing = input.studentIds.filter((id) => !students.some((s) => s.id === id));
    if (missing.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${missing.length} of those pupils could not be found.`,
      );
    }

    // A trigger checks this too. Named here because "Kofi is an SHS pupil and
    // this is a JHS subject" is actionable and a constraint violation is not.
    const wrongLevel = students.filter((s) => s.currentLevelId !== offering.levelId);
    if (wrongLevel.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${wrongLevel.map((s) => s.admissionNumber).join(', ')} ${
          wrongLevel.length === 1 ? 'is' : 'are'
        } at a different level from this subject.`,
      );
    }

    const inactive = students.filter((s) => s.status !== 'ACTIVE');
    if (inactive.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${inactive.map((s) => s.admissionNumber).join(', ')} ${
          inactive.length === 1 ? 'is' : 'are'
        } not an active pupil.`,
      );
    }

    const existing = await this.prisma.courseEnrollment.findMany({
      where: { courseOfferingId: offeringId, studentId: { in: input.studentIds } },
      select: { studentId: true, status: true },
    });

    const live = existing.filter((e) => e.status !== 'DROPPED').map((e) => e.studentId);
    const toEnrol = input.studentIds.filter((id) => !live.includes(id));

    if (toEnrol.length === 0) {
      return { enrolled: 0, alreadyEnrolled: live.length };
    }

    if (offering.maxEnrollment !== null) {
      const after = offering._count.enrollments + toEnrol.length;
      if (after > offering.maxEnrollment) {
        throw new ProblemException(
          'UNPROCESSABLE',
          `That would put ${after} pupils in a subject capped at ${offering.maxEnrollment}.`,
        );
      }
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        for (const studentId of toEnrol) {
          const dropped = existing.find(
            (e) => e.studentId === studentId && e.status === 'DROPPED',
          );

          // Re-registering the SAME section is an update, not a second row:
          // UNIQUE (student_id, course_offering_id) is unconditional.
          if (dropped) {
            await tx.courseEnrollment.update({
              where: {
                studentId_courseOfferingId: { studentId, courseOfferingId: offeringId },
              },
              data: { status: 'REGISTERED', droppedAt: null, dropReason: null },
            });
            continue;
          }

          await tx.courseEnrollment.create({
            data: {
              studentId,
              courseOfferingId: offeringId,
              academicPeriodId: offering.academicPeriodId,
              courseId: offering.courseId,
              registeredById,
            },
          });
        }
      });
    } catch (error) {
      throw this.translate(error, {
        unique: 'One of those pupils is already taking this course this term.',
      });
    }

    return { enrolled: toEnrol.length, alreadyEnrolled: live.length };
  }

  /**
   * Drops a pupil from a subject. The row stays, with a reason.
   *
   * Deleting it would take the attendance and marks already recorded against
   * it with it — and those are what a dispute is settled from.
   */
  async dropEnrollment(
    scope: AccessScope,
    offeringId: string,
    studentId: string,
    input: DropEnrollmentInput,
  ): Promise<{ dropped: true }> {
    this.requireInstitutionScope(scope);

    const enrollment = await this.prisma.courseEnrollment.findFirst({
      where: { courseOfferingId: offeringId, studentId },
      select: { id: true, status: true },
    });
    if (!enrollment) throw ProblemException.notFound('That enrolment');

    if (enrollment.status === 'DROPPED') {
      throw new ProblemException('STATE_INVALID', 'That pupil has already been dropped.');
    }

    const locked = await this.prisma.courseResult.findFirst({
      where: { courseEnrollmentId: enrollment.id, status: 'LOCKED' },
      select: { id: true },
    });
    if (locked) {
      throw new ProblemException(
        'STATE_INVALID',
        'This pupil’s result has been published, so they cannot now be dropped from the subject.',
      );
    }

    await this.prisma.courseEnrollment.update({
      where: { id: enrollment.id },
      data: { status: 'DROPPED', droppedAt: new Date(), dropReason: input.reason },
    });

    return { dropped: true };
  }

  // ── Class group enrolments ────────────────────────────────────────────────

  /**
   * Puts pupils in a class for the year.
   *
   * A partial unique index allows only ONE ACTIVE class per pupil per year, so
   * moving a pupil means ending the old membership in the same transaction —
   * which is what makes this a transfer rather than two conflicting truths.
   */
  async addToClass(
    scope: AccessScope,
    classGroupId: string,
    input: AddToClassInput,
    createdById: string,
  ): Promise<{ added: number; transferred: number }> {
    this.requireInstitutionScope(scope);

    const classGroup = await this.prisma.classGroup.findUnique({
      where: { id: classGroupId },
      select: { id: true, academicYearId: true, levelId: true, capacity: true },
    });
    if (!classGroup) throw ProblemException.notFound('That class');

    const students = await this.prisma.student.findMany({
      where: { id: { in: input.studentIds }, deletedAt: null },
      select: { id: true, currentLevelId: true, admissionNumber: true },
    });

    if (students.length !== input.studentIds.length) {
      throw new ProblemException('UNPROCESSABLE', 'One or more of those pupils was not found.');
    }

    const wrongLevel = students.filter((s) => s.currentLevelId !== classGroup.levelId);
    if (wrongLevel.length > 0) {
      throw new ProblemException(
        'UNPROCESSABLE',
        `${wrongLevel.map((s) => s.admissionNumber).join(', ')} ${
          wrongLevel.length === 1 ? 'is' : 'are'
        } at a different level from this class.`,
      );
    }

    const startDate = input.startDate ? new Date(input.startDate) : new Date();
    let added = 0;
    let transferred = 0;

    await this.prisma.$transaction(async (tx) => {
      for (const student of students) {
        const current = await tx.classGroupEnrollment.findFirst({
          where: {
            studentId: student.id,
            academicYearId: classGroup.academicYearId,
            status: 'ACTIVE',
          },
          select: { id: true, classGroupId: true },
        });

        if (current?.classGroupId === classGroupId) continue;

        if (current) {
          await tx.classGroupEnrollment.update({
            where: { id: current.id },
            data: { status: 'TRANSFERRED', endDate: startDate },
          });
          transferred++;
        } else {
          added++;
        }

        await tx.classGroupEnrollment.create({
          data: {
            studentId: student.id,
            classGroupId,
            academicYearId: classGroup.academicYearId,
            status: 'ACTIVE',
            startDate,
            createdById,
          },
        });
      }
    });

    return { added, transferred };
  }

  async listClassMembers(
    _scope: AccessScope,
    classGroupId: string,
  ): Promise<ClassGroupEnrollment[]> {
    return this.prisma.classGroupEnrollment.findMany({
      where: { classGroupId, status: 'ACTIVE' },
      include: {
        student: {
          select: {
            admissionNumber: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ── Students ──────────────────────────────────────────────────────────────

  async listStudents(scope: AccessScope, query: ListStudentsQuery): Promise<unknown[]> {
    this.requireInstitutionScope(scope);

    return this.prisma.student.findMany({
      where: {
        deletedAt: null,
        ...(query.levelId ? { currentLevelId: query.levelId } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.classGroupId
          ? { classEnrollments: { some: { classGroupId: query.classGroupId, status: 'ACTIVE' } } }
          : {}),
        ...(query.search
          ? {
              OR: [
                { admissionNumber: { contains: query.search, mode: 'insensitive' } },
                { user: { firstName: { contains: query.search, mode: 'insensitive' } } },
                { user: { lastName: { contains: query.search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        admissionNumber: true,
        status: true,
        currentLevelId: true,
        admissionDate: true,
        user: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ admissionNumber: 'asc' }],
      take: query.limit ?? 50,
    });
  }

  async getStudent(scope: AccessScope, id: string): Promise<unknown> {
    this.requireInstitutionScope(scope);

    const student = await this.prisma.student.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        admissionNumber: true,
        indexNumber: true,
        status: true,
        boardingStatus: true,
        currentLevelId: true,
        currentProgrammeId: true,
        admissionDate: true,
        exitDate: true,
        homeAddress: true,
        previousSchool: true,
        user: {
          select: { firstName: true, middleName: true, lastName: true, dateOfBirth: true, gender: true },
        },
        classEnrollments: {
          where: { status: 'ACTIVE' },
          select: { classGroupId: true, academicYearId: true },
        },
      },
    });

    // Welfare notes are deliberately absent: they sit behind
    // students.welfare.read, which is a separate permission for a reason.
    if (!student) throw ProblemException.notFound('That pupil');
    return student;
  }

  /**
   * Admits a pupil, creating their user account in the same transaction.
   *
   * The account starts INVITED with no password. An admission is a record that
   * somebody joined the school, not a decision that they may sign in — those
   * are different things, and conflating them is how dormant credentials get
   * created for children.
   */
  async createStudent(scope: AccessScope, input: CreateStudentInput): Promise<unknown> {
    this.requireInstitutionScope(scope);

    const level = await this.prisma.level.findUnique({
      where: { id: input.currentLevelId },
      select: { id: true },
    });
    if (!level) throw ProblemException.notFound('That level');

    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            firstName: input.firstName,
            middleName: input.middleName ?? null,
            lastName: input.lastName,
            dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null,
            gender: input.gender ?? null,
            // The admission number doubles as the login identifier, which
            // satisfies the "at least one identifier" CHECK without inventing
            // a phone number for a child who may not have one.
            username: input.admissionNumber.toLowerCase(),
            status: 'INVITED',
          },
          select: { id: true },
        });

        return tx.student.create({
          data: {
            userId: user.id,
            admissionNumber: input.admissionNumber,
            currentLevelId: input.currentLevelId,
            currentProgrammeId: input.currentProgrammeId ?? null,
            admissionDate: new Date(input.admissionDate),
            boardingStatus: input.boardingStatus ?? 'DAY',
            homeAddress: input.homeAddress ?? null,
            previousSchool: input.previousSchool ?? null,
            status: 'ACTIVE',
          },
          select: {
            id: true,
            admissionNumber: true,
            status: true,
            user: { select: { firstName: true, lastName: true } },
          },
        });
      });
    } catch (error) {
      throw this.translate(error, {
        unique: `Admission number ${input.admissionNumber} is already in use.`,
      });
    }
  }

  async updateStudent(
    scope: AccessScope,
    id: string,
    input: UpdateStudentInput,
  ): Promise<unknown> {
    this.requireInstitutionScope(scope);

    const student = await this.prisma.student.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    });
    if (!student) throw ProblemException.notFound('That pupil');

    // Typed as the UNCHECKED input so scalar foreign keys (currentLevelId,
    // currentProgrammeId) may sit beside ordinary fields; the checked variant
    // insists those arrive as nested connects.
    const data: Prisma.StudentUncheckedUpdateInput = {
      ...(input.currentLevelId ? { currentLevelId: input.currentLevelId } : {}),
      ...(input.currentProgrammeId ? { currentProgrammeId: input.currentProgrammeId } : {}),
      ...(input.boardingStatus ? { boardingStatus: input.boardingStatus } : {}),
      ...(input.homeAddress !== undefined ? { homeAddress: input.homeAddress } : {}),
      ...(input.previousSchool !== undefined ? { previousSchool: input.previousSchool } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.exitDate ? { exitDate: new Date(input.exitDate) } : {}),
    };

    return this.prisma.student.update({
      where: { id },
      data,
      select: { id: true, admissionNumber: true, status: true, exitDate: true },
    });
  }

  // ── Shared ────────────────────────────────────────────────────────────────

  /**
   * Turns a Prisma constraint error into a sentence.
   *
   * Anything unrecognised is rethrown untouched: a guessed message on an error
   * nobody anticipated is worse than the original, because it sends whoever
   * reads it looking in the wrong place.
   */
  private translate(error: unknown, messages: { unique?: string }): unknown {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002' && messages.unique) {
        return new ProblemException('STATE_INVALID', messages.unique);
      }
      if (error.code === 'P2003') {
        return new ProblemException(
          'UNPROCESSABLE',
          'Something this refers to does not exist.',
        );
      }
    }
    return error;
  }

  private requireInstitutionScope(scope: AccessScope): void {
    if (scope.condition !== 'ANY_IN_SCOPE') {
      throw ProblemException.permissionDenied('manage school records');
    }
  }
}
