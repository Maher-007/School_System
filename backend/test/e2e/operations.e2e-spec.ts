/**
 * Running a term through the API alone.
 *
 * The point of these endpoints is that the setup which previously required
 * hand-written database rows now happens over HTTP. So the spine of this file
 * is one long sequence — level, course, term, offering, teacher, pupils,
 * enrolment — after which the teacher can take a register and enter marks
 * WITHOUT ANY FIXTURE HAVING TOUCHED THE DATABASE DIRECTLY. If that sequence
 * works, the gap that forced dev-demo.ts is closed.
 *
 * The rest of the file is the refusals: a pupil at the wrong level, a teacher
 * who is not staff, a level whose period type someone tries to change.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  cleanupStaffProfiles,
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  login,
  makeStaff,
} from './harness';

describe('School operations (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const userIds: string[] = [];
  const staffIds: string[] = [];

  let adminToken: string;
  let teacherToken: string;
  let teacherUserId: string;
  let outsiderUserId: string;

  /** Everything below is created through the API, in order. */
  let levelId: string;
  let otherLevelId: string;
  let courseId: string;
  let academicYearId: string;
  let periodId: string;
  let offeringId: string;
  let assignmentId: string;
  let amaId: string;
  let kofiId: string;
  let strangerId: string;

  const tag = Math.floor(100_000 + Math.random() * 899_999).toString();
  /**
   * Academic years cannot overlap — a gist exclusion constraint enforces it
   * across the whole table — and the shared harness builds its years in the
   * 3200s. This suite sits in the 2800s so the two can never collide.
   */
  const yearStart = 2800 + (Number(tag) % 90);
  const yearName = `${yearStart}/${yearStart + 1}`;
  const api = () => request(app.getHttpServer());
  const asAdmin = () => ({ Authorization: `Bearer ${adminToken}` });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    const admin = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    const outsider = await createUserWithRole(app, 'TEACHER');
    userIds.push(admin.userId, teacher.userId, outsider.userId);
    teacherUserId = teacher.userId;
    outsiderUserId = outsider.userId;

    // Only one of the two is made staff, so "not a member of staff" is a case
    // the assignment endpoint actually has to handle.
    await makeStaff(app, teacher.userId);
    staffIds.push(teacher.userId);

    adminToken = (await login(app, admin.phone)).accessToken;
    teacherToken = (await login(app, teacher.phone)).accessToken;
  });

  afterAll(async () => {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['marks', async () => {
        const marks = await prisma.mark.findMany({
          where: { courseOfferingId: offeringId },
          select: { id: true },
        });
        if (marks.length > 0) {
          await prisma.$transaction([
            prisma.$executeRaw`ALTER TABLE mark_revisions DISABLE TRIGGER mark_revisions_append_only`,
            prisma.$executeRaw`DELETE FROM mark_revisions WHERE mark_id = ANY(${marks.map((m) => m.id)}::uuid[])`,
            prisma.$executeRaw`ALTER TABLE mark_revisions ENABLE TRIGGER mark_revisions_append_only`,
          ]);
        }
        await prisma.courseResult.deleteMany({ where: { courseOfferingId: offeringId } });
        await prisma.mark.deleteMany({ where: { courseOfferingId: offeringId } });
      }],
      ['attendance', async () => {
        const sessions = await prisma.classSession.findMany({
          where: { courseOfferingId: offeringId },
          select: { id: true },
        });
        await prisma.studentAttendanceRecord.deleteMany({
          where: { classSessionId: { in: sessions.map((s) => s.id) } },
        });
        await prisma.classSession.deleteMany({ where: { courseOfferingId: offeringId } });
      }],
      ['enrolments', () => prisma.courseEnrollment.deleteMany({ where: { courseOfferingId: offeringId } })],
      ['assignments', () => prisma.courseOfferingTeacher.deleteMany({ where: { courseOfferingId: offeringId } })],
      ['offering', () => prisma.courseOffering.deleteMany({ where: { id: offeringId } })],
      ['course', () => prisma.course.deleteMany({ where: { id: courseId } })],
      ['period', () => prisma.academicPeriod.deleteMany({ where: { id: periodId } })],
      ['year', () => prisma.academicYear.deleteMany({ where: { id: academicYearId } })],
      ['students', async () => {
        const ids = [amaId, kofiId, strangerId].filter(Boolean);
        const students = await prisma.student.findMany({
          where: { id: { in: ids } },
          select: { userId: true },
        });
        await prisma.student.deleteMany({ where: { id: { in: ids } } });
        await prisma.user.deleteMany({ where: { id: { in: students.map((s) => s.userId) } } });
      }],
      ['levels', () => prisma.level.deleteMany({ where: { id: { in: [levelId, otherLevelId].filter(Boolean) } } })],
      ['staff', () => cleanupStaffProfiles(app, staffIds)],
      ['users', () => cleanupUsers(app, userIds)],
    ];

    try {
      for (const [what, run] of steps) {
        try {
          await run();
        } catch (error) {
          console.warn(`teardown: could not clean up ${what}:`, (error as Error).message);
        }
      }
    } finally {
      await app.close();
    }
  });

  // ── The spine ─────────────────────────────────────────────────────────────

  describe('building a term over HTTP', () => {
    it('creates a level', async () => {
      const res = await api()
        .post('/api/v1/levels')
        .set(asAdmin())
        .send({
          code: `OPS-${tag}`,
          name: 'Operations Junior High',
          periodType: 'TERM',
          periodsPerYear: 3,
        })
        .expect(201);

      levelId = res.body.id;
      expect(res.body.periodType).toBe('TERM');
      // Uppercased by the schema, so a code cannot differ only by case.
      expect(res.body.code).toBe(`OPS-${tag}`);
    });

    it('refuses a second level with the same code', async () => {
      const res = await api()
        .post('/api/v1/levels')
        .set(asAdmin())
        .send({ code: `OPS-${tag}`, name: 'Duplicate', periodType: 'TERM', periodsPerYear: 3 })
        .expect(409);
      expect(res.body.detail).toContain('already exists');
    });

    it('refuses to change a level’s period type', async () => {
      // Not "rejects the value" — the field is absent from the shape entirely,
      // because composite keys carry period type down to report cards and a
      // change would orphan everything beneath it.
      const res = await api()
        .patch(`/api/v1/levels/${levelId}`)
        .set(asAdmin())
        .send({ periodType: 'SEMESTER' })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('creates a course on that level', async () => {
      const res = await api()
        .post('/api/v1/courses')
        .set(asAdmin())
        .send({
          levelId,
          code: `OPS-MATH-${tag}`,
          name: 'Mathematics',
          periodsPerWeek: 5,
        })
        .expect(201);
      courseId = res.body.id;
    });

    it('creates an academic year and a term', async () => {
      const year = await api()
        .post('/api/v1/academic-years')
        .set(asAdmin())
        .send({
          name: yearName,
          startDate: `${yearStart}-09-01`,
          endDate: `${yearStart + 1}-07-31`,
        })
        .expect(201);
      academicYearId = year.body.id;

      const period = await api()
        .post('/api/v1/academic-periods')
        .set(asAdmin())
        .send({
          academicYearId,
          levelId,
          sequence: 1,
          name: 'Term 1',
          startDate: `${yearStart}-09-01`,
          endDate: `${yearStart}-12-19`,
        })
        .expect(201);
      periodId = period.body.id;
      expect(period.body.periodType).toBe('TERM');
    });

    it('opens the subject for that term', async () => {
      const res = await api()
        .post('/api/v1/course-offerings')
        .set(asAdmin())
        .send({ academicPeriodId: periodId, courseId, periodsPerWeek: 5 })
        .expect(201);

      offeringId = res.body.id;
      // Both derived from the term, never accepted from the caller — they feed
      // the composite keys that stop an offering claiming another level's term.
      expect(res.body.levelId).toBe(levelId);
      expect(res.body.periodType).toBe('TERM');
      // Null on a TERM level; a CHECK constraint would refuse anything else.
      expect(res.body.creditHours).toBeNull();
    });

    it('admits two pupils', async () => {
      for (const [name, slot] of [['Ama', 'ama'], ['Kofi', 'kofi']] as const) {
        const res = await api()
          .post('/api/v1/students')
          .set(asAdmin())
          .send({
            firstName: name,
            lastName: 'Mensah',
            admissionNumber: `OPS-${tag}-${slot.toUpperCase()}`,
            currentLevelId: levelId,
            admissionDate: `${yearStart}-09-01`,
          })
          .expect(201);

        if (slot === 'ama') amaId = res.body.id;
        else kofiId = res.body.id;
      }

      // The account exists but cannot sign in: an admission is a record that
      // somebody joined, not a decision that they may log in.
      const student = await prisma.student.findUniqueOrThrow({
        where: { id: amaId },
        select: { user: { select: { status: true, passwordHash: true } } },
      });
      expect(student.user.status).toBe('INVITED');
      expect(student.user.passwordHash).toBeNull();
    });

    it('assigns the teacher', async () => {
      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/teachers`)
        .set(asAdmin())
        .send({ teacherUserId })
        .expect(201);

      assignmentId = res.body.assignmentId;
      expect(assignmentId).toBeTruthy();
    });

    it('enrols both pupils', async () => {
      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set(asAdmin())
        .send({ studentIds: [amaId, kofiId] })
        .expect(201);

      expect(res.body).toEqual({ enrolled: 2, alreadyEnrolled: 0 });
    });

    it('is idempotent about pupils who are already enrolled', async () => {
      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set(asAdmin())
        .send({ studentIds: [amaId, kofiId] })
        .expect(201);

      expect(res.body).toEqual({ enrolled: 0, alreadyEnrolled: 2 });
    });

    it('LETS THE TEACHER WORK — nothing here touched the database directly', async () => {
      // The whole point. Up to now every fixture in this file arrived over
      // HTTP, and the teacher's ASSIGNED scope resolves from those rows.
      const sessions = await api()
        .get('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);
      expect(sessions.body.data).toEqual([]);

      const created = await api()
        .post('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${teacherToken}`)
        .send({
          courseOfferingId: offeringId,
          sessionDate: `${yearStart}-09-15`,
          startTime: '08:00',
          endTime: '08:40',
        })
        .expect(201);

      const register = await api()
        .get(`/api/v1/class-sessions/${created.body.id}/register`)
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);

      expect(register.body.entries).toHaveLength(2);
      expect(
        register.body.entries.map((e: { firstName: string }) => e.firstName).sort(),
      ).toEqual(['Ama', 'Kofi']);
    });
  });

  // ── The refusals ──────────────────────────────────────────────────────────

  describe('refusing what cannot be right', () => {
    it('refuses to assign someone who is not staff', async () => {
      // A trigger says the same thing. This says it in a sentence.
      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/teachers`)
        .set(asAdmin())
        .send({ teacherUserId: outsiderUserId })
        .expect(422);
      expect(res.body.detail).toContain('not a member of staff');
    });

    it('refuses to assign the same teacher twice', async () => {
      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/teachers`)
        .set(asAdmin())
        .send({ teacherUserId })
        .expect(409);
      expect(res.body.detail).toContain('already has this subject');
    });

    it('refuses a pupil from another level', async () => {
      const other = await api()
        .post('/api/v1/levels')
        .set(asAdmin())
        .send({
          code: `OPS2-${tag}`,
          name: 'Operations Senior High',
          periodType: 'TERM',
          periodsPerYear: 3,
        })
        .expect(201);
      otherLevelId = other.body.id;

      const stranger = await api()
        .post('/api/v1/students')
        .set(asAdmin())
        .send({
          firstName: 'Stranger',
          lastName: 'Mensah',
          admissionNumber: `OPS-${tag}-X`,
          currentLevelId: otherLevelId,
          admissionDate: `${yearStart}-09-01`,
        })
        .expect(201);
      strangerId = stranger.body.id;

      const res = await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set(asAdmin())
        .send({ studentIds: [strangerId] })
        .expect(422);

      // Names the pupil, because "a constraint was violated" is not actionable.
      expect(res.body.detail).toContain(`OPS-${tag}-X`);
      expect(res.body.detail).toContain('different level');
    });

    it('saves nobody when one pupil in the batch is wrong', async () => {
      const before = await prisma.courseEnrollment.count({
        where: { courseOfferingId: offeringId },
      });

      await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set(asAdmin())
        .send({ studentIds: [amaId, strangerId] })
        .expect(422);

      const after = await prisma.courseEnrollment.count({
        where: { courseOfferingId: offeringId },
      });
      expect(after).toBe(before);
    });

    it('refuses a duplicate admission number', async () => {
      const res = await api()
        .post('/api/v1/students')
        .set(asAdmin())
        .send({
          firstName: 'Copy',
          lastName: 'Mensah',
          admissionNumber: `OPS-${tag}-AMA`,
          currentLevelId: levelId,
          admissionDate: `${yearStart}-09-01`,
        })
        .expect(409);
      expect(res.body.detail).toContain('already in use');
    });

    it('requires a reason to drop a pupil', async () => {
      await api()
        .delete(`/api/v1/course-offerings/${offeringId}/enrollments/${kofiId}`)
        .set(asAdmin())
        .send({})
        .expect(400);
    });

    it('refuses to mark a pupil as left without a leaving date', async () => {
      const res = await api()
        .patch(`/api/v1/students/${kofiId}`)
        .set(asAdmin())
        .send({ status: 'WITHDRAWN' })
        .expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses a teacher these administrative routes entirely', async () => {
      // A teacher holds no enrollments.manage, under any condition.
      await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set('Authorization', `Bearer ${teacherToken}`)
        .send({ studentIds: [amaId] })
        .expect(403);

      await api()
        .post('/api/v1/students')
        .set('Authorization', `Bearer ${teacherToken}`)
        .send({
          firstName: 'Nope',
          lastName: 'Mensah',
          admissionNumber: `OPS-${tag}-N`,
          currentLevelId: levelId,
          admissionDate: `${yearStart}-09-01`,
        })
        .expect(403);
    });
  });

  // ── Dropping and re-registering ───────────────────────────────────────────

  describe('dropping a pupil', () => {
    it('drops with a reason, and the register stops showing them', async () => {
      await api()
        .delete(`/api/v1/course-offerings/${offeringId}/enrollments/${kofiId}`)
        .set(asAdmin())
        .send({ reason: 'Moved to another set' })
        .expect(200);

      const session = await prisma.classSession.findFirstOrThrow({
        where: { courseOfferingId: offeringId },
        select: { id: true },
      });

      const register = await api()
        .get(`/api/v1/class-sessions/${session.id}/register`)
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);

      // Someone who left should not sit on the register being marked absent
      // every week.
      expect(register.body.entries).toHaveLength(1);
      expect(register.body.entries[0].firstName).toBe('Ama');
    });

    it('keeps the row rather than deleting it', async () => {
      const enrollment = await prisma.courseEnrollment.findFirstOrThrow({
        where: { courseOfferingId: offeringId, studentId: kofiId },
        select: { status: true, dropReason: true, droppedAt: true },
      });
      // Deleting it would take the attendance and marks recorded against it —
      // which are what a dispute is settled from.
      expect(enrollment.status).toBe('DROPPED');
      expect(enrollment.dropReason).toBe('Moved to another set');
      expect(enrollment.droppedAt).not.toBeNull();
    });

    it('re-registers the same pupil by updating, not duplicating', async () => {
      // UNIQUE (student_id, course_offering_id) is unconditional, so the same
      // section cannot become a second row.
      await api()
        .post(`/api/v1/course-offerings/${offeringId}/enrollments`)
        .set(asAdmin())
        .send({ studentIds: [kofiId] })
        .expect(201);

      const rows = await prisma.courseEnrollment.findMany({
        where: { courseOfferingId: offeringId, studentId: kofiId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe('REGISTERED');
      expect(rows[0]!.dropReason).toBeNull();
    });

    it('refuses to drop somebody twice', async () => {
      await api()
        .delete(`/api/v1/course-offerings/${offeringId}/enrollments/${kofiId}`)
        .set(asAdmin())
        .send({ reason: 'Again' })
        .expect(200);

      const res = await api()
        .delete(`/api/v1/course-offerings/${offeringId}/enrollments/${kofiId}`)
        .set(asAdmin())
        .send({ reason: 'And again' })
        .expect(409);
      expect(res.body.detail).toContain('already been dropped');
    });
  });

  // ── Ending an assignment ──────────────────────────────────────────────────

  describe('ending a teacher’s assignment', () => {
    it('stops their access on the next request, and keeps the record', async () => {
      await api()
        .delete(`/api/v1/course-offerings/${offeringId}/teachers/${assignmentId}`)
        .set(asAdmin())
        .expect(200);

      const sessions = await api()
        .get('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);
      expect(sessions.body.data).toEqual([]);

      // The assignment survives, so who taught what is still answerable.
      const row = await prisma.courseOfferingTeacher.findUniqueOrThrow({
        where: { id: assignmentId },
        select: { unassignedAt: true },
      });
      expect(row.unassignedAt).not.toBeNull();
    });

    it('refuses to end it a second time', async () => {
      const res = await api()
        .delete(`/api/v1/course-offerings/${offeringId}/teachers/${assignmentId}`)
        .set(asAdmin())
        .expect(409);
      expect(res.body.detail).toContain('already ended');
    });
  });
});
