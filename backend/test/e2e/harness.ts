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
import { Prisma } from '@prisma/client';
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
  roleKey: 'SUPERADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT',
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

// ── Marking fixtures (§13) ───────────────────────────────────────────────────

export interface MarkingFixture {
  gradingScaleId: string;
  assessmentSchemeId: string;
  componentIdByCode: Record<string, string>;
}

/**
 * A WASSCE-shaped scale: A1 at 80, down to F9 at 0.
 *
 * The band at 0 is not decoration — the database refuses to activate a scale
 * without one, because a pupil scoring 12 would otherwise match no band and
 * come out with no grade at all.
 */
const GRADE_BANDS: Array<[number, string, string, boolean]> = [
  [80, 'A1', 'Excellent', true],
  [70, 'B2', 'Very good', true],
  [65, 'B3', 'Good', true],
  [60, 'C4', 'Credit', true],
  [55, 'C5', 'Credit', true],
  [50, 'C6', 'Credit', true],
  [45, 'D7', 'Pass', true],
  [40, 'E8', 'Pass', true],
  [0, 'F9', 'Fail', false],
];

/** A four-point scale, where every band carries the grade point a GPA needs. */
const GRADE_POINTS: Array<[number, string, number, boolean]> = [
  [80, 'A', 4.0, true],
  [70, 'B', 3.0, true],
  [60, 'C', 2.0, true],
  [50, 'D', 1.0, true],
  [0, 'F', 0.0, false],
];

export async function createGradingScale(
  app: INestApplication,
  levelId: string,
  createdById: string,
  scaleType: 'GRADE_BANDS' | 'GRADE_POINTS' = 'GRADE_BANDS',
  scoreDecimals = 0,
): Promise<string> {
  const prisma = app.get(PrismaService);

  const scale = await prisma.gradingScale.create({
    data: {
      name: `E2E ${scaleType} ${randomPhone().slice(-6)}`,
      levelId,
      scaleType,
      passMark: 40,
      scoreDecimals,
      createdById,
      bands: {
        // No scaleType here: it is half of the composite foreign key
        // (grading_scale_id, scale_type), so Prisma fills both columns from
        // the parent scale. That is the point of the composite key — a band
        // cannot claim a type its own scale does not have.
        create:
          scaleType === 'GRADE_BANDS'
            ? GRADE_BANDS.map(([minScore, gradeLabel, interpretation, isPass], i) => ({
                minScore,
                gradeLabel,
                interpretation,
                isPass,
                sortOrder: i,
              }))
            : GRADE_POINTS.map(([minScore, gradeLabel, gradePoint, isPass], i) => ({
                minScore,
                gradeLabel,
                gradePoint,
                isPass,
                sortOrder: i,
              })),
      },
    },
    select: { id: true },
  });

  // Activated only once the bands are in: the completeness trigger checks the
  // bands at the moment of activation, so an empty scale cannot go ACTIVE.
  await prisma.gradingScale.update({ where: { id: scale.id }, data: { status: 'ACTIVE' } });
  return scale.id;
}

/**
 * A marking scheme, created through the database rather than the API so a test
 * can set up weightings without first standing up an administrator.
 *
 * DRAFT while the components go in, ACTIVE afterwards, because the
 * weights-sum-to-100 trigger only applies to an ACTIVE scheme — which is what
 * lets a scheme be assembled one component at a time.
 */
export async function createAssessmentScheme(
  app: INestApplication,
  levelId: string,
  components: Array<{
    code: string;
    weightPercent: number;
    maxRawScore: number;
    group?: 'CONTINUOUS_ASSESSMENT' | 'EXAMINATION';
    isRequired?: boolean;
  }>,
): Promise<{ id: string; componentIdByCode: Record<string, string> }> {
  const prisma = app.get(PrismaService);

  const scheme = await prisma.assessmentScheme.create({
    data: {
      name: `E2E scheme ${randomPhone().slice(-6)}`,
      levelId,
      components: {
        create: components.map((c, i) => ({
          code: c.code,
          name: c.code,
          componentGroup: c.group ?? (c.code === 'EXAM' ? 'EXAMINATION' : 'CONTINUOUS_ASSESSMENT'),
          weightPercent: c.weightPercent,
          maxRawScore: c.maxRawScore,
          isRequired: c.isRequired ?? true,
          sortOrder: i,
        })),
      },
    },
    select: { id: true },
  });

  await prisma.assessmentScheme.update({ where: { id: scheme.id }, data: { status: 'ACTIVE' } });

  const rows = await prisma.assessmentComponent.findMany({
    where: { assessmentSchemeId: scheme.id },
    select: { id: true, code: true },
  });

  return {
    id: scheme.id,
    componentIdByCode: Object.fromEntries(rows.map((r) => [r.code, r.id])),
  };
}

/** Points an offering at a scheme and a scale — the §13 snapshot. */
export async function attachMarking(
  app: INestApplication,
  offeringId: string,
  assessmentSchemeId: string,
  gradingScaleId: string,
): Promise<void> {
  await app.get(PrismaService).courseOffering.update({
    where: { id: offeringId },
    data: { assessmentSchemeId, gradingScaleId },
  });
}

/**
 * The usual case in one call: a 30/70 scheme on a WASSCE-shaped scale, both
 * attached to the offering.
 */
export async function setUpMarking(
  app: INestApplication,
  fixture: TeachingFixture,
  createdById: string,
): Promise<MarkingFixture> {
  const gradingScaleId = await createGradingScale(app, fixture.levelId, createdById);
  const scheme = await createAssessmentScheme(app, fixture.levelId, [
    { code: 'CA', weightPercent: 30, maxRawScore: 30 },
    { code: 'EXAM', weightPercent: 70, maxRawScore: 100 },
  ]);

  await attachMarking(app, fixture.offeringId, scheme.id, gradingScaleId);

  return {
    gradingScaleId,
    assessmentSchemeId: scheme.id,
    componentIdByCode: scheme.componentIdByCode,
  };
}

/**
 * Removes marking configuration. Marks and results go first, then the scheme
 * and scale — FK order, and the scale's bands cannot be deleted while any
 * result still points at them.
 */
export async function cleanupMarking(
  app: INestApplication,
  fixture: TeachingFixture,
  marking: MarkingFixture,
): Promise<void> {
  const prisma = app.get(PrismaService);

  const markIds = (
    await prisma.mark.findMany({
      where: { courseOfferingId: fixture.offeringId },
      select: { id: true },
    })
  ).map((m) => m.id);

  // mark_revisions is append-only by trigger, so it is emptied with a raw
  // DELETE that runs with the trigger disabled for this statement only.
  if (markIds.length > 0) {
    await prisma.$transaction([
      prisma.$executeRaw`ALTER TABLE mark_revisions DISABLE TRIGGER mark_revisions_append_only`,
      prisma.$executeRaw`DELETE FROM mark_revisions WHERE mark_id = ANY(${markIds}::uuid[])`,
      prisma.$executeRaw`ALTER TABLE mark_revisions ENABLE TRIGGER mark_revisions_append_only`,
    ]);
  }

  // Publishing a report card LOCKS the results behind it, by trigger. Unlock
  // them first or the deletes below are refused.
  await prisma.$transaction([
    prisma.$executeRaw`ALTER TABLE course_results DISABLE TRIGGER course_results_locked_guard`,
    prisma.$executeRaw`
      UPDATE course_results SET status = 'IN_PROGRESS', locked_at = NULL,
                                submitted_by = NULL, submitted_at = NULL
       WHERE course_offering_id = ${fixture.offeringId}::uuid`,
    prisma.$executeRaw`ALTER TABLE course_results ENABLE TRIGGER course_results_locked_guard`,
  ]);

  await prisma.courseResult.deleteMany({ where: { courseOfferingId: fixture.offeringId } });
  await prisma.mark.deleteMany({ where: { courseOfferingId: fixture.offeringId } });
  await prisma.courseOffering.updateMany({
    where: { id: fixture.offeringId },
    data: { assessmentSchemeId: null, gradingScaleId: null },
  });

  // Two guards stand between here and a deleted component, and both are doing
  // their job:
  //
  //   * the scheme LOCKS ITSELF on the first mark, so re-weighting cannot
  //     restate totals already computed;
  //   * an ACTIVE scheme's weights must sum to 100, and removing the
  //     components takes that to zero.
  //
  // Retiring the scheme first is the honest way past the second: a RETIRED
  // scheme is not held to the sum, because nothing is being marked against it
  // any more. Test teardown, not something the application ever does.
  await prisma.assessmentScheme.updateMany({
    where: { id: marking.assessmentSchemeId },
    data: { lockedAt: null, status: 'RETIRED' },
  });
  await prisma.assessmentComponent.deleteMany({
    where: { assessmentSchemeId: marking.assessmentSchemeId },
  });
  await prisma.assessmentScheme.deleteMany({ where: { id: marking.assessmentSchemeId } });

  await prisma.gradingScale.updateMany({
    where: { id: marking.gradingScaleId },
    data: { status: 'RETIRED' },
  });
  await prisma.gradingScaleBand.deleteMany({
    where: { gradingScaleId: marking.gradingScaleId },
  });
  await prisma.gradingScale.deleteMany({ where: { id: marking.gradingScaleId } });
}

// ── Report card fixtures (§14) ───────────────────────────────────────────────

/**
 * A pupil who can actually log in.
 *
 * `createStudent` makes an INVITED user with no password, which is right for
 * most fixtures but useless for testing the SELF read path. This registers a
 * real STUDENT account first and hangs a student record off it.
 */
export async function createStudentWithLogin(
  app: INestApplication,
  levelId: string,
  firstName: string,
): Promise<{ studentId: string; userId: string; phone: string }> {
  const prisma = app.get(PrismaService);
  const account = await createUserWithRole(app, 'STUDENT');
  const suffix = Math.floor(100_000 + Math.random() * 899_999).toString();

  await prisma.user.update({
    where: { id: account.userId },
    data: { firstName, lastName: 'Pupil' },
  });

  const student = await prisma.student.create({
    data: {
      userId: account.userId,
      admissionNumber: 'E2E-' + suffix,
      currentLevelId: levelId,
      admissionDate: new Date(),
      status: 'ACTIVE',
    },
    select: { id: true },
  });

  return { studentId: student.id, userId: account.userId, phone: account.phone };
}

export interface ClassFixture {
  classGroupId: string;
  yearGroupId: string;
  code: string;
}

/** A class group in the fixture's academic year, ready to hold pupils. */
export async function createClassGroup(
  app: INestApplication,
  fixture: TeachingFixture,
  tag: string,
): Promise<ClassFixture> {
  const prisma = app.get(PrismaService);
  const suffix = Math.floor(100_000 + Math.random() * 899_999).toString();

  const yearGroupId = await ensureYearGroup(
    app,
    fixture.levelId,
    1,
    `${tag}-YG`,
    `${tag} Year One`,
  );

  const code = `${tag}-${suffix}`;
  const classGroup = await prisma.classGroup.create({
    data: {
      academicYearId: fixture.academicYearId,
      levelId: fixture.levelId,
      yearGroupId,
      code,
      name: `${tag} Class`,
    },
    select: { id: true },
  });

  return { classGroupId: classGroup.id, yearGroupId, code };
}

/** Puts a pupil in a class for the year. */
export async function addToClass(
  app: INestApplication,
  studentId: string,
  fixture: TeachingFixture,
  classFixture: ClassFixture,
  createdById: string,
): Promise<void> {
  await app.get(PrismaService).classGroupEnrollment.create({
    data: {
      studentId,
      classGroupId: classFixture.classGroupId,
      academicYearId: fixture.academicYearId,
      status: 'ACTIVE',
      startDate: new Date(),
      createdById,
    },
  });
}

/**
 * Marks a pupil and submits the result, straight through the database.
 *
 * Deliberately not via the API: these tests are about what happens to results
 * AFTER a teacher has finished with them, and standing up a teacher, an
 * assignment and a login for each one would bury that.
 */
export async function submitResultFor(
  app: INestApplication,
  studentId: string,
  fixture: TeachingFixture,
  marking: MarkingFixture,
  scores: { CA: number; EXAM: number },
  submittedById: string,
): Promise<void> {
  const prisma = app.get(PrismaService);

  const enrollment = await prisma.courseEnrollment.findFirstOrThrow({
    where: { studentId, courseOfferingId: fixture.offeringId },
    select: { id: true },
  });

  for (const [code, rawScore] of Object.entries(scores)) {
    await prisma.mark.upsert({
      where: {
        courseEnrollmentId_assessmentComponentId: {
          courseEnrollmentId: enrollment.id,
          assessmentComponentId: marking.componentIdByCode[code] as string,
        },
      },
      create: {
        courseEnrollmentId: enrollment.id,
        assessmentComponentId: marking.componentIdByCode[code] as string,
        courseOfferingId: fixture.offeringId,
        rawScore,
        enteredById: submittedById,
      },
      update: { rawScore, updatedById: submittedById, version: { increment: 1 } },
    });
  }
}

/**
 * Computes and submits every result in an offering.
 *
 * Mirrors what MarksRepository.submitResults does, without the HTTP layer:
 * total, band, position, then SUBMITTED.
 */
export async function submitOffering(
  app: INestApplication,
  fixture: TeachingFixture,
  marking: MarkingFixture,
  submittedById: string,
): Promise<void> {
  const prisma = app.get(PrismaService);

  const [components, bands, offering] = await Promise.all([
    prisma.assessmentComponent.findMany({
      where: { assessmentSchemeId: marking.assessmentSchemeId },
      select: { id: true, code: true, weightPercent: true, maxRawScore: true, isRequired: true },
    }),
    prisma.gradingScaleBand.findMany({
      where: { gradingScaleId: marking.gradingScaleId },
      select: { id: true, minScore: true, gradeLabel: true, gradePoint: true, isPass: true },
    }),
    prisma.courseOffering.findUniqueOrThrow({
      where: { id: fixture.offeringId },
      select: { creditHours: true, academicPeriodId: true },
    }),
  ]);

  const enrollments = await prisma.courseEnrollment.findMany({
    where: { courseOfferingId: fixture.offeringId, status: { in: ['REGISTERED', 'COMPLETED'] } },
    select: { id: true, studentId: true },
  });

  const marks = await prisma.mark.findMany({
    where: { courseEnrollmentId: { in: enrollments.map((e) => e.id) } },
    select: {
      courseEnrollmentId: true,
      assessmentComponentId: true,
      rawScore: true,
      specialCode: true,
    },
  });

  const { assignPositions, bandFor, computeTotal } = await import('../../src/results/grading');

  const totals = enrollments.map((enrollment) => {
    const outcome = computeTotal(
      components.map((c) => ({
        id: c.id,
        code: c.code,
        weightPercent: c.weightPercent.toNumber(),
        maxRawScore: c.maxRawScore.toNumber(),
        isRequired: c.isRequired,
      })),
      marks
        .filter((m) => m.courseEnrollmentId === enrollment.id)
        .map((m) => ({
          componentId: m.assessmentComponentId,
          rawScore: m.rawScore === null ? null : m.rawScore.toNumber(),
          specialCode: m.specialCode as never,
        })),
      0,
    );
    return {
      enrollment,
      courseEnrollmentId: enrollment.id,
      total: outcome.kind === 'TOTAL' ? outcome.total : null,
    };
  });

  const rankings = assignPositions(totals);
  const submittedAt = new Date();

  for (const row of totals) {
    const band =
      row.total === null
        ? null
        : bandFor(
            bands.map((b) => ({
              id: b.id,
              minScore: b.minScore.toNumber(),
              gradeLabel: b.gradeLabel,
              gradePoint: b.gradePoint === null ? null : b.gradePoint.toNumber(),
              isPass: b.isPass,
            })),
            row.total,
          );

    const ranking = rankings.get(row.courseEnrollmentId);
    const gradePoint = band?.gradePoint ?? null;
    const creditHours = offering.creditHours;

    const values = {
      totalScore: row.total,
      gradingScaleId: marking.gradingScaleId,
      gradingScaleBandId: band?.id ?? null,
      gradeLabel: band?.gradeLabel ?? null,
      gradePoint,
      creditHours: gradePoint !== null ? creditHours : null,
      qualityPoints:
        gradePoint !== null && creditHours !== null
          ? new Prisma.Decimal(gradePoint).mul(creditHours)
          : null,
      isPass: band?.isPass ?? null,
      position: ranking?.position ?? null,
      positionTied: ranking?.tied ?? false,
      computedAt: submittedAt,
      status: 'SUBMITTED' as const,
      submittedById,
      submittedAt,
    };

    await prisma.courseResult.upsert({
      where: { courseEnrollmentId: row.courseEnrollmentId },
      create: {
        courseEnrollmentId: row.courseEnrollmentId,
        courseOfferingId: fixture.offeringId,
        academicPeriodId: offering.academicPeriodId,
        studentId: row.enrollment.studentId,
        ...values,
      },
      update: { ...values, version: { increment: 1 } },
    });
  }
}

/** Removes report cards and their batch, in FK order. */
export async function cleanupReportCards(
  app: INestApplication,
  classFixture: ClassFixture,
): Promise<void> {
  const prisma = app.get(PrismaService);

  const cards = await prisma.reportCard.findMany({
    where: { classGroupId: classFixture.classGroupId },
    select: { id: true },
  });
  const cardIds = cards.map((c) => c.id);

  // Signoffs and revisions are append-only by trigger, so they are removed
  // with the trigger disabled for these statements only. Teardown, never
  // something the application does.
  if (cardIds.length > 0) {
    await prisma.$transaction([
      prisma.$executeRaw`ALTER TABLE report_card_signoffs DISABLE TRIGGER report_card_signoffs_append_only`,
      prisma.$executeRaw`ALTER TABLE report_card_revisions DISABLE TRIGGER report_card_revisions_append_only`,
      prisma.$executeRaw`DELETE FROM report_card_revisions WHERE report_card_id = ANY(${cardIds}::uuid[])`,
      prisma.$executeRaw`DELETE FROM report_card_signoffs WHERE report_card_id = ANY(${cardIds}::uuid[])`,
      prisma.$executeRaw`ALTER TABLE report_card_signoffs ENABLE TRIGGER report_card_signoffs_append_only`,
      prisma.$executeRaw`ALTER TABLE report_card_revisions ENABLE TRIGGER report_card_revisions_append_only`,
    ]);
  }

  // Published cards are FROZEN BY TRIGGER, and the trigger refuses this
  // teardown too — as it should; that is the rule working. Returning them to
  // DRAFT therefore needs the trigger disabled for this statement only.
  await prisma.$transaction([
    prisma.$executeRaw`ALTER TABLE report_cards DISABLE TRIGGER report_cards_frozen_once_published`,
    prisma.$executeRaw`
      UPDATE report_cards SET status = 'DRAFT', published_at = NULL, published_by = NULL,
                              reviewed_at = NULL, reviewed_by = NULL
       WHERE class_group_id = ${classFixture.classGroupId}::uuid`,
    prisma.$executeRaw`ALTER TABLE report_cards ENABLE TRIGGER report_cards_frozen_once_published`,
  ]);

  await prisma.reportCardLine.deleteMany({ where: { reportCardId: { in: cardIds } } });
  await prisma.reportCard.deleteMany({ where: { id: { in: cardIds } } });

  const batches = await prisma.reportCardBatch.findMany({
    where: { classGroupId: classFixture.classGroupId },
    select: { id: true },
  });
  if (batches.length > 0) {
    await prisma.$transaction([
      prisma.$executeRaw`ALTER TABLE report_card_signoffs DISABLE TRIGGER report_card_signoffs_append_only`,
      prisma.$executeRaw`DELETE FROM report_card_signoffs WHERE report_card_batch_id = ANY(${batches.map((b) => b.id)}::uuid[])`,
      prisma.$executeRaw`ALTER TABLE report_card_signoffs ENABLE TRIGGER report_card_signoffs_append_only`,
    ]);
  }
  await prisma.reportCardBatch.deleteMany({ where: { classGroupId: classFixture.classGroupId } });
}

export async function cleanupClassFixture(
  app: INestApplication,
  classFixture: ClassFixture,
): Promise<void> {
  const prisma = app.get(PrismaService);
  await prisma.classGroupEnrollment.deleteMany({
    where: { classGroupId: classFixture.classGroupId },
  });
  await prisma.classGroup.deleteMany({ where: { id: classFixture.classGroupId } });
}
