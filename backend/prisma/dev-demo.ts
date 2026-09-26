/**
 * A working JHS scenario for manual testing, against the DEV database.
 *
 * Several things the marking and reporting flows need have no endpoints yet —
 * levels, students, enrolments and teacher assignments are all still
 * database-only. Without them the API is testable only as far as signing in,
 * so this script creates one coherent term that the rest can be driven
 * through: a class of five, one subject, a teacher assigned to it, and the
 * DevParent account linked to one of the pupils.
 *
 *   npx ts-node --compiler-options {"module":"CommonJS"} backend/prisma/dev-demo.ts
 *
 * Idempotent by a fixed tag, so re-running it reuses what it already made
 * rather than piling up another term beside it.
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const DEV_DATABASE_NAME = 'sms';
const TAG = 'DEMO';

/**
 * The ONLY two databases these scripts may write known passwords into:
 *
 *   - the local Docker dev database, named `sms`
 *   - the dev Supabase project, matched by its exact host from
 *     SUPABASE_DATABASE_URL — not by "anything on supabase.com", which would
 *     let it run against a production project that merely shares a provider
 *
 * Known passwords in a real database are a standing invitation. Widening this
 * guard is a deliberate act, which is why it names hosts rather than patterns.
 */
function assertIsDevDatabase(url: string): void {
  const target = new URL(url);
  const name = target.pathname.replace(/^\//, '');

  const isLocalDev =
    name === DEV_DATABASE_NAME &&
    ['localhost', '127.0.0.1', '::1'].includes(target.hostname);

  const devSupabase = process.env.SUPABASE_DATABASE_URL;
  const isDevSupabase =
    devSupabase !== undefined && new URL(devSupabase).hostname === target.hostname;

  if (!isLocalDev && !isDevSupabase) {
    throw new Error(
      `Refusing to write dev data to ${target.hostname}/${name}. ` +
        'These scripts only run against the local "sms" database or the dev ' +
        'Supabase project named in SUPABASE_DATABASE_URL.',
    );
  }
}

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');
  assertIsDevDatabase(url);

  const teacher = await requireDevUser('+233200000003', 'TEACHER');
  const admin = await requireDevUser('+233200000002', 'ADMIN');
  const parent = await requireDevUser('+233200000004', 'PARENT');

  // ── Level, year, term ─────────────────────────────────────────────────────
  //
  // periodType TERM, so this level runs terms rather than semesters and the
  // composite foreign keys downstream refuse anything else (§3.1).
  const level = await upsertLevel();
  const year = await upsertYear();
  const period = await upsertPeriod(level.id, year.id);

  // ── Grading scale and marking scheme ──────────────────────────────────────
  const scale = await upsertGradingScale(level.id, admin.id);
  const scheme = await upsertScheme(level.id);

  // ── Course, offering, teacher ─────────────────────────────────────────────
  const course = await upsertCourse(level.id);
  const offering = await upsertOffering(period.id, level.id, course.id, scheme.id, scale.id);

  const existingAssignment = await prisma.courseOfferingTeacher.findFirst({
    where: { courseOfferingId: offering.id, teacherUserId: teacher.id, unassignedAt: null },
  });
  if (!existingAssignment) {
    // A teacher must be staff before they can be assigned; a trigger enforces
    // it, and the class-teacher rule depends on the same thing.
    await prisma.staffProfile.upsert({
      where: { userId: teacher.id },
      create: {
        userId: teacher.id,
        staffNumber: `${TAG}-STAFF-1`,
        staffType: 'TEACHING',
        jobTitle: 'Mathematics Teacher',
        employmentStatus: 'ACTIVE',
        employmentStartDate: new Date('2024-09-01'),
      },
      update: {},
    });

    await prisma.courseOfferingTeacher.create({
      data: {
        courseOfferingId: offering.id,
        teacherUserId: teacher.id,
        role: 'LEAD',
        assignedById: admin.id,
      },
    });
  }

  // ── Class group and pupils ────────────────────────────────────────────────
  const classGroup = await upsertClassGroup(level.id, year.id);

  const names = ['Ama', 'Kofi', 'Esi', 'Yaa', 'Kwame'];
  const students: Array<{ id: string; name: string }> = [];

  for (const [index, name] of names.entries()) {
    const admissionNumber = `${TAG}-${String(index + 1).padStart(3, '0')}`;

    let student = await prisma.student.findFirst({
      where: { admissionNumber },
      select: { id: true },
    });

    if (!student) {
      const user = await prisma.user.create({
        data: {
          firstName: name,
          lastName: 'Mensah',
          username: `demo-${admissionNumber.toLowerCase()}`,
          status: 'ACTIVE',
        },
        select: { id: true },
      });

      student = await prisma.student.create({
        data: {
          userId: user.id,
          admissionNumber,
          currentLevelId: level.id,
          admissionDate: new Date('2025-09-01'),
          status: 'ACTIVE',
        },
        select: { id: true },
      });
    }

    students.push({ id: student.id, name });

    const inClass = await prisma.classGroupEnrollment.findFirst({
      where: { studentId: student.id, academicYearId: year.id, status: 'ACTIVE' },
    });
    if (!inClass) {
      await prisma.classGroupEnrollment.create({
        data: {
          studentId: student.id,
          classGroupId: classGroup.id,
          academicYearId: year.id,
          status: 'ACTIVE',
          startDate: new Date('2025-09-01'),
          createdById: admin.id,
        },
      });
    }

    // Kwame is left OUT of the subject deliberately: building report cards
    // then has someone to skip, which is the more interesting case.
    if (name === 'Kwame') continue;

    const enrolled = await prisma.courseEnrollment.findFirst({
      where: { studentId: student.id, courseOfferingId: offering.id },
    });
    if (!enrolled) {
      await prisma.courseEnrollment.create({
        data: {
          studentId: student.id,
          courseOfferingId: offering.id,
          academicPeriodId: period.id,
          courseId: course.id,
          registeredById: admin.id,
        },
      });
    }
  }

  // The parent account, linked to Ama only — so the 404-not-403 boundary is
  // something you can actually try by hand.
  const ama = students[0]!;
  const link = await prisma.studentGuardian.findFirst({
    where: { studentId: ama.id, guardianUserId: parent.id },
  });
  if (!link) {
    await prisma.studentGuardian.create({
      data: {
        studentId: ama.id,
        guardianUserId: parent.id,
        relationship: 'MOTHER',
        status: 'ACTIVE',
        linkedVia: 'ADMIN_CREATED',
      },
    });
  }

  const components = await prisma.assessmentComponent.findMany({
    where: { assessmentSchemeId: scheme.id },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, code: true, maxRawScore: true },
  });

  console.log('\nDemo term ready.\n');
  console.log(`  level             ${level.id}  (${TAG} JHS, TERM)`);
  console.log(`  academic year     ${year.id}`);
  console.log(`  academic period   ${period.id}`);
  console.log(`  class group       ${classGroup.id}`);
  console.log(`  course offering   ${offering.id}   <- marks go here`);
  console.log(`  grading scale     ${scale.id}`);
  console.log(`  marking scheme    ${scheme.id}`);
  console.log('\n  components');
  for (const c of components) {
    console.log(`    ${c.code.padEnd(5)} ${c.id}  (out of ${c.maxRawScore})`);
  }
  console.log('\n  pupils');
  for (const s of students) {
    const note =
      s.name === 'Kwame'
        ? '  (in the class, NOT in the subject)'
        : s.name === 'Ama'
          ? '  (DevParent is linked to this one)'
          : '';
    console.log(`    ${s.name.padEnd(6)} ${s.id}${note}`);
  }
  console.log('');
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function requireDevUser(mobileE164: string, label: string) {
  const user = await prisma.user.findFirst({
    where: { mobileE164, deletedAt: null },
    select: { id: true },
  });
  if (!user) {
    throw new Error(
      `The Dev${label[0]}${label.slice(1).toLowerCase()} account (${mobileE164}) is missing. ` +
        'Run backend/prisma/dev-accounts.ts first.',
    );
  }
  return user;
}

async function upsertLevel() {
  const existing = await prisma.level.findFirst({ where: { code: `${TAG}-JHS` } });
  if (existing) return existing;
  return prisma.level.create({
    data: {
      code: `${TAG}-JHS`,
      name: 'Demo Junior High',
      periodType: 'TERM',
      // Three terms a year, which is what makes this a TERM level rather than
      // a two-semester one.
      periodsPerYear: 3,
      sortOrder: 1,
    },
  });
}

async function upsertYear() {
  const existing = await prisma.academicYear.findFirst({ where: { name: '2025/2026' } });
  if (existing) return existing;
  return prisma.academicYear.create({
    data: {
      name: '2025/2026',
      startDate: new Date('2025-09-01'),
      endDate: new Date('2026-07-31'),
    },
  });
}

async function upsertPeriod(levelId: string, academicYearId: string) {
  const existing = await prisma.academicPeriod.findFirst({
    where: { academicYearId, levelId, sequence: 1 },
  });
  if (existing) return existing;
  return prisma.academicPeriod.create({
    data: {
      academicYearId,
      levelId,
      periodType: 'TERM',
      sequence: 1,
      name: 'Term 1',
      startDate: new Date('2025-09-01'),
      endDate: new Date('2025-12-19'),
    },
  });
}

async function upsertGradingScale(levelId: string, createdById: string) {
  const existing = await prisma.gradingScale.findFirst({
    where: { name: `${TAG} WASSCE-style`, status: 'ACTIVE' },
  });
  if (existing) return existing;

  const bands: Array<[number, string, string, boolean]> = [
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

  const scale = await prisma.gradingScale.create({
    data: {
      name: `${TAG} WASSCE-style`,
      levelId,
      scaleType: 'GRADE_BANDS',
      passMark: 40,
      scoreDecimals: 0,
      createdById,
      bands: {
        create: bands.map(([minScore, gradeLabel, interpretation, isPass], i) => ({
          minScore,
          gradeLabel,
          interpretation,
          isPass,
          sortOrder: i,
        })),
      },
    },
    select: { id: true },
  });

  return prisma.gradingScale.update({
    where: { id: scale.id },
    data: { status: 'ACTIVE' },
  });
}

async function upsertScheme(levelId: string) {
  const existing = await prisma.assessmentScheme.findFirst({
    where: { name: `${TAG} 30/70`, status: 'ACTIVE' },
  });
  if (existing) return existing;

  const scheme = await prisma.assessmentScheme.create({
    data: {
      name: `${TAG} 30/70`,
      levelId,
      components: {
        create: [
          {
            code: 'CA',
            name: 'Class score',
            componentGroup: 'CONTINUOUS_ASSESSMENT',
            weightPercent: 30,
            maxRawScore: 30,
            sortOrder: 0,
          },
          {
            code: 'EXAM',
            name: 'End-of-term exam',
            componentGroup: 'EXAMINATION',
            weightPercent: 70,
            maxRawScore: 100,
            sortOrder: 1,
          },
        ],
      },
    },
    select: { id: true },
  });

  return prisma.assessmentScheme.update({
    where: { id: scheme.id },
    data: { status: 'ACTIVE' },
  });
}

async function upsertCourse(levelId: string) {
  const existing = await prisma.course.findFirst({ where: { code: `${TAG}-MATH` } });
  if (existing) return existing;
  return prisma.course.create({
    data: {
      levelId,
      periodType: 'TERM',
      code: `${TAG}-MATH`,
      name: 'Mathematics',
      defaultPeriodsPerWeek: 5,
    },
  });
}

async function upsertOffering(
  academicPeriodId: string,
  levelId: string,
  courseId: string,
  assessmentSchemeId: string,
  gradingScaleId: string,
) {
  const existing = await prisma.courseOffering.findFirst({
    where: { academicPeriodId, courseId, sectionCode: 'A' },
  });
  if (existing) {
    return prisma.courseOffering.update({
      where: { id: existing.id },
      data: { assessmentSchemeId, gradingScaleId },
    });
  }
  return prisma.courseOffering.create({
    data: {
      academicPeriodId,
      levelId,
      periodType: 'TERM',
      courseId,
      sectionCode: 'A',
      periodsPerWeek: 5,
      status: 'ACTIVE',
      assessmentSchemeId,
      gradingScaleId,
    },
  });
}

async function upsertClassGroup(levelId: string, academicYearId: string) {
  const existing = await prisma.classGroup.findFirst({
    where: { academicYearId, code: `${TAG}-JHS2B` },
  });
  if (existing) return existing;

  const yearGroup = await prisma.yearGroup.upsert({
    where: { levelId_ordinal: { levelId, ordinal: 2 } },
    create: { levelId, ordinal: 2, code: `${TAG}-JHS2`, name: 'JHS 2' },
    update: {},
    select: { id: true },
  });

  return prisma.classGroup.create({
    data: {
      academicYearId,
      levelId,
      yearGroupId: yearGroup.id,
      code: `${TAG}-JHS2B`,
      name: 'JHS 2B',
    },
  });
}

main()
  .catch((error: unknown) => {
    console.error('Failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
