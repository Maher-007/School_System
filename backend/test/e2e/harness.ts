/**
 * Boots the real application for end-to-end tests.
 *
 * Deliberately mirrors main.ts: the global prefix, cookie parsing and the
 * problem-document filter all affect what a caller actually sees, so a test
 * against a differently-configured app would prove very little.
 *
 * NOTE ON THE DATABASE: these run against the development database. It holds
 * no real data — only the seeded roles and permissions — and fixtures use
 * randomised phone numbers and are cleaned up afterwards. A dedicated
 * sms_test database with its own migrate/seed step is the better long-term
 * answer; this is a deliberate shortcut, recorded rather than hidden.
 */

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { AppModule } from '../../src/app.module';
import { ProblemExceptionFilter } from '../../src/common/filters/problem-exception.filter';
import { PrismaService } from '../../src/prisma/prisma.service';

export async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

  const app = moduleRef.createNestApplication({ rawBody: true });
  app.use(cookieParser());
  app.setGlobalPrefix('api/v1', { exclude: ['healthz', 'readyz'] });
  app.useGlobalFilters(new ProblemExceptionFilter());

  await app.init();
  return app;
}

/** Unique per run, so repeated runs cannot collide on the unique phone index. */
export function randomPhone(): string {
  return '+2332' + Math.floor(10_000_000 + Math.random() * 89_999_999).toString();
}

export const TEST_PASSWORD = 'correct horse battery staple';

/**
 * Creates an ACTIVE user holding one role.
 *
 * Registration goes through the real endpoint so the actual code path runs;
 * activation and the role grant are done directly, because the verification
 * route is not wired yet and no endpoint issues role assignments.
 */
export async function createUserWithRole(
  app: INestApplication,
  roleKey: 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT',
): Promise<{ userId: string; phone: string }> {
  const prisma = app.get(PrismaService);
  const phone = randomPhone();

  const request = (await import('supertest')).default;
  await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({
      firstName: 'Test',
      lastName: roleKey,
      mobileE164: phone,
      password: TEST_PASSWORD,
      acceptedTermsVersion: '2026-01',
    })
    .expect(202);

  // mobileE164 is unique only via a PARTIAL index in raw SQL (scoped to
  // deleted_at IS NULL), which Prisma does not know about, so it cannot be
  // used as an update where-clause. Look it up first.
  const found = await prisma.user.findFirstOrThrow({
    where: { mobileE164: phone, deletedAt: null },
    select: { id: true },
  });
  const user = await prisma.user.update({
    where: { id: found.id },
    data: { status: 'ACTIVE', mobileVerifiedAt: new Date() },
    select: { id: true },
  });

  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  await prisma.userRoleAssignment.create({
    data: {
      userId: user.id,
      roleId: role.id,
      scopeType: 'INSTITUTION',
      scopeId: null,
      grantedById: user.id,
    },
  });

  return { userId: user.id, phone };
}

export async function login(
  app: INestApplication,
  phone: string,
): Promise<{ accessToken: string; refreshCookie: string }> {
  const request = (await import('supertest')).default;
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ identifier: phone, password: TEST_PASSWORD })
    .expect(200);

  const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;
  const refreshCookie = (setCookie ?? []).find((c) => c.startsWith('sms_refresh=')) ?? '';

  return { accessToken: res.body.accessToken as string, refreshCookie };
}

/** Removes everything a test created. Users are soft-deleted: login_attempts
 *  is append-only and its trigger correctly refuses to release the rows. */
export async function cleanupUsers(app: INestApplication, userIds: string[]): Promise<void> {
  if (userIds.length === 0) return;
  const prisma = app.get(PrismaService);
  await prisma.userRoleAssignment.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.updateMany({
    where: { id: { in: userIds } },
    data: { deletedAt: new Date(), status: 'DEACTIVATED' },
  });
}

// ── Student and guardian fixtures ────────────────────────────────────────────

/** Students need a Level; create one once and reuse it. */
export async function ensureTestLevel(app: INestApplication): Promise<string> {
  const prisma = app.get(PrismaService);
  const existing = await prisma.level.findUnique({ where: { code: 'E2E-JHS' } });
  if (existing) return existing.id;

  const level = await prisma.level.create({
    data: {
      code: 'E2E-JHS',
      name: 'E2E Junior High',
      periodType: 'TERM',
      periodsPerYear: 3,
      sortOrder: 99,
    },
    select: { id: true },
  });
  return level.id;
}

/**
 * An admin-created student. Students do not self-register, so this mirrors the
 * real flow: a user row in INVITED status plus a student record.
 */
export async function createStudent(
  app: INestApplication,
  levelId: string,
  firstName: string,
): Promise<{ studentId: string; userId: string; admissionNumber: string }> {
  const prisma = app.get(PrismaService);
  const suffix = Math.floor(100_000 + Math.random() * 899_999).toString();
  const admissionNumber = 'E2E-' + suffix;

  const user = await prisma.user.create({
    data: {
      firstName,
      lastName: 'Pupil',
      // A username satisfies the "at least one login identifier" CHECK.
      username: 'e2e-' + suffix,
      status: 'INVITED',
    },
    select: { id: true },
  });

  const student = await prisma.student.create({
    data: {
      userId: user.id,
      admissionNumber,
      currentLevelId: levelId,
      admissionDate: new Date(),
      status: 'ACTIVE',
    },
    select: { id: true },
  });

  return { studentId: student.id, userId: user.id, admissionNumber };
}

export async function linkGuardian(
  app: INestApplication,
  studentId: string,
  guardianUserId: string,
  status: 'ACTIVE' | 'REVOKED' | 'SUSPENDED' | 'PENDING' = 'ACTIVE',
): Promise<void> {
  const prisma = app.get(PrismaService);
  await prisma.studentGuardian.create({
    data: {
      studentId,
      guardianUserId,
      relationship: 'MOTHER',
      status,
      linkedVia: 'ADMIN_CREATED',
    },
  });
}

/** Guardian links are FK RESTRICT, so they must go before the students. */
export async function cleanupStudents(
  app: INestApplication,
  studentIds: string[],
  studentUserIds: string[],
): Promise<void> {
  if (studentIds.length === 0) return;
  const prisma = app.get(PrismaService);
  await prisma.studentGuardian.deleteMany({ where: { studentId: { in: studentIds } } });
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
  await prisma.user.updateMany({
    where: { id: { in: studentUserIds } },
    data: { deletedAt: new Date(), status: 'DEACTIVATED' },
  });
}

// ── Scoped roles and academic-year fixtures ──────────────────────────────────

/**
 * A user whose role is granted over a NARROWER scope than the institution —
 * an "SHS Admin" rather than an institution-wide one.
 *
 * This is the isolation axis this system actually has. It is single-institution
 * by design (assumption A1), so the boundary that matters is between levels,
 * faculties and departments, not between schools.
 */
export async function createUserWithScopedRole(
  app: INestApplication,
  roleKey: 'ADMIN' | 'TEACHER',
  scopeType: 'LEVEL' | 'FACULTY' | 'DEPARTMENT',
  scopeId: string,
): Promise<{ userId: string; phone: string }> {
  const prisma = app.get(PrismaService);
  const { userId, phone } = await createUserWithRole(app, roleKey);

  // Replace the institution-wide assignment created above with a scoped one.
  await prisma.userRoleAssignment.deleteMany({ where: { userId } });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey } });
  await prisma.userRoleAssignment.create({
    data: { userId, roleId: role.id, scopeType, scopeId, grantedById: userId },
  });

  return { userId, phone };
}

export async function cleanupAcademicYears(
  app: INestApplication,
  names: string[],
): Promise<void> {
  if (names.length === 0) return;
  await app.get(PrismaService).academicYear.deleteMany({ where: { name: { in: names } } });
}

/** A level with a chosen period model, so terms and semesters can both be exercised. */
export async function ensureLevel(
  app: INestApplication,
  code: string,
  periodType: 'TERM' | 'SEMESTER',
  name: string,
): Promise<string> {
  const prisma = app.get(PrismaService);
  const existing = await prisma.level.findUnique({ where: { code } });
  if (existing) return existing.id;

  const level = await prisma.level.create({
    data: { code, name, periodType, periodsPerYear: periodType === 'TERM' ? 3 : 2, sortOrder: 98 },
    select: { id: true },
  });
  return level.id;
}

/** Removes periods and the year they belong to, in FK order. */
export async function cleanupAcademicYearByName(
  app: INestApplication,
  name: string,
): Promise<void> {
  const prisma = app.get(PrismaService);
  const year = await prisma.academicYear.findUnique({ where: { name }, select: { id: true } });
  if (!year) return;
  await prisma.academicPeriod.deleteMany({ where: { academicYearId: year.id } });
  await prisma.academicYear.delete({ where: { id: year.id } });
}

export async function cleanupCourses(app: INestApplication, codes: string[]): Promise<void> {
  if (codes.length === 0) return;
  await app.get(PrismaService).course.deleteMany({ where: { code: { in: codes } } });
}

// ── Year group, staff and class fixtures ─────────────────────────────────────

export async function ensureYearGroup(
  app: INestApplication,
  levelId: string,
  ordinal: number,
  code: string,
  name: string,
): Promise<string> {
  const prisma = app.get(PrismaService);
  const existing = await prisma.yearGroup.findUnique({
    where: { levelId_ordinal: { levelId, ordinal } },
  });
  if (existing) return existing.id;

  const created = await prisma.yearGroup.create({
    data: { levelId, ordinal, code, name },
    select: { id: true },
  });
  return created.id;
}

/**
 * Gives a user an employment record.
 *
 * Holding the TEACHER role is NOT the same as being staff: the role says what
 * someone may do, the staff profile says the institution employs them. Several
 * constraints care about the latter.
 */
export async function makeStaff(app: INestApplication, userId: string): Promise<void> {
  const prisma = app.get(PrismaService);
  const suffix = Math.floor(100_000 + Math.random() * 899_999).toString();
  await prisma.staffProfile.create({
    data: {
      userId,
      staffNumber: 'E2E-STAFF-' + suffix,
      staffType: 'TEACHING',
      jobTitle: 'Teacher',
    },
  });
}

export async function cleanupClassGroups(
  app: INestApplication,
  codes: string[],
): Promise<void> {
  if (codes.length === 0) return;
  await app.get(PrismaService).classGroup.deleteMany({ where: { code: { in: codes } } });
}

export async function cleanupStaffProfiles(
  app: INestApplication,
  userIds: string[],
): Promise<void> {
  if (userIds.length === 0) return;
  await app.get(PrismaService).staffProfile.deleteMany({ where: { userId: { in: userIds } } });
}

// ── Teaching fixtures: offering, assignment, enrollment, session ─────────────

export interface TeachingFixture {
  levelId: string;
  academicYearId: string;
  academicPeriodId: string;
  courseId: string;
  offeringId: string;
}

/** An academic year, term, course and offering, ready to teach. */
export async function createTeachingFixture(
  app: INestApplication,
  levelId: string,
  tag: string,
): Promise<TeachingFixture> {
  const prisma = app.get(PrismaService);
  const n = Math.floor(100_000 + Math.random() * 899_999).toString();

  const year = await prisma.academicYear.create({
    data: {
      name: `${3200 + (Number(n) % 300)}/${3201 + (Number(n) % 300)}`,
      startDate: new Date(`${3200 + (Number(n) % 300)}-09-01`),
      endDate: new Date(`${3201 + (Number(n) % 300)}-07-31`),
    },
    select: { id: true, startDate: true },
  });

  const level = await prisma.level.findUniqueOrThrow({ where: { id: levelId } });

  const period = await prisma.academicPeriod.create({
    data: {
      academicYearId: year.id,
      levelId,
      periodType: level.periodType,
      sequence: 1,
      name: `${tag} Term 1`,
      startDate: year.startDate,
      endDate: new Date(year.startDate.getTime() + 90 * 86_400_000),
    },
    select: { id: true },
  });

  const course = await prisma.course.create({
    data: {
      levelId,
      periodType: level.periodType,
      code: `${tag}-${n}`,
      name: `${tag} Subject`,
      defaultPeriodsPerWeek: 5,
      defaultCreditHours: level.periodType === 'SEMESTER' ? 3 : null,
    },
    select: { id: true },
  });

  const offering = await prisma.courseOffering.create({
    data: {
      academicPeriodId: period.id,
      levelId,
      periodType: level.periodType,
      courseId: course.id,
      periodsPerWeek: 5,
      creditHours: level.periodType === 'SEMESTER' ? 3 : null,
      status: 'ACTIVE',
    },
    select: { id: true },
  });

  return {
    levelId,
    academicYearId: year.id,
    academicPeriodId: period.id,
    courseId: course.id,
    offeringId: offering.id,
  };
}

/** Assigns a teacher. Returns the assignment id so it can be ended later. */
export async function assignTeacher(
  app: INestApplication,
  offeringId: string,
  teacherUserId: string,
): Promise<string> {
  const row = await app.get(PrismaService).courseOfferingTeacher.create({
    data: { courseOfferingId: offeringId, teacherUserId, assignedById: teacherUserId },
    select: { id: true },
  });
  return row.id;
}

/** Ends an assignment without deleting it: rights stop, history remains. */
export async function unassignTeacher(app: INestApplication, assignmentId: string): Promise<void> {
  await app
    .get(PrismaService)
    .courseOfferingTeacher.update({
      where: { id: assignmentId },
      data: { unassignedAt: new Date() },
    });
}

export async function enrolStudent(
  app: INestApplication,
  studentId: string,
  fixture: TeachingFixture,
  registeredById: string,
): Promise<string> {
  const row = await app.get(PrismaService).courseEnrollment.create({
    data: {
      studentId,
      courseOfferingId: fixture.offeringId,
      academicPeriodId: fixture.academicPeriodId,
      courseId: fixture.courseId,
      registeredById,
    },
    select: { id: true },
  });
  return row.id;
}

/** Removes a teaching fixture and everything hanging off it, in FK order. */
export async function cleanupTeachingFixture(
  app: INestApplication,
  fixture: TeachingFixture,
): Promise<void> {
  const prisma = app.get(PrismaService);
  const sessions = await prisma.classSession.findMany({
    where: { courseOfferingId: fixture.offeringId },
    select: { id: true },
  });
  const sessionIds = sessions.map((s) => s.id);

  await prisma.studentAttendanceRecord.deleteMany({ where: { classSessionId: { in: sessionIds } } });
  await prisma.classSession.deleteMany({ where: { courseOfferingId: fixture.offeringId } });
  await prisma.courseEnrollment.deleteMany({ where: { courseOfferingId: fixture.offeringId } });
  await prisma.courseOfferingTeacher.deleteMany({ where: { courseOfferingId: fixture.offeringId } });
  await prisma.courseOffering.deleteMany({ where: { id: fixture.offeringId } });
  await prisma.course.deleteMany({ where: { id: fixture.courseId } });
  await prisma.academicPeriod.deleteMany({ where: { id: fixture.academicPeriodId } });
  await prisma.academicYear.deleteMany({ where: { id: fixture.academicYearId } });
}
