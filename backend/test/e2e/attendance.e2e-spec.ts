/**
 * Attendance — the ASSIGNED boundary.
 *
 * This is the first surface governed by ASSIGNED, and the property under test
 * is that a teacher may take the register for the classes they actually teach
 * and for nothing else. Two teachers, two subjects, one pupil in each.
 *
 * The test that matters most is the last one: ending an assignment must revoke
 * access on the very next request. The guard resolves teaching assignments
 * from live rows precisely so that a teacher who hands a class over cannot
 * keep marking it.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  assignTeacher,
  cleanupStaffProfiles,
  cleanupStudents,
  cleanupTeachingFixture,
  cleanupUsers,
  createStudent,
  createTeachingFixture,
  createTestApp,
  createUserWithRole,
  enrolStudent,
  ensureLevel,
  login,
  makeStaff,
  unassignTeacher,
  type TeachingFixture,
} from './harness';

describe('Attendance (e2e)', () => {
  let app: INestApplication;

  const userIds: string[] = [];
  const staffIds: string[] = [];
  const studentIds: string[] = [];
  const studentUserIds: string[] = [];
  const fixtures: TeachingFixture[] = [];

  let mathsTeacherToken: string;
  let englishTeacherToken: string;
  let adminToken: string;

  let mathsFixture: TeachingFixture;
  let englishFixture: TeachingFixture;

  let mathsTeacherId: string;
  let mathsAssignmentId: string;
  let pupilId: string;

  const sessionIdByOffering = new Map<string, string>();

  beforeAll(async () => {
    app = await createTestApp();
    const levelId = await ensureLevel(app, 'E2E-JHS', 'TERM', 'E2E Junior High');

    const maths = await createUserWithRole(app, 'TEACHER');
    const english = await createUserWithRole(app, 'TEACHER');
    const admin = await createUserWithRole(app, 'ADMIN');
    userIds.push(maths.userId, english.userId, admin.userId);
    mathsTeacherId = maths.userId;

    await makeStaff(app, maths.userId);
    await makeStaff(app, english.userId);
    staffIds.push(maths.userId, english.userId);

    mathsFixture = await createTeachingFixture(app, levelId, 'ATT-MATHS');
    englishFixture = await createTeachingFixture(app, levelId, 'ATT-ENG');
    fixtures.push(mathsFixture, englishFixture);

    mathsAssignmentId = await assignTeacher(app, mathsFixture.offeringId, maths.userId);
    await assignTeacher(app, englishFixture.offeringId, english.userId);

    const pupil = await createStudent(app, levelId, 'Akosua');
    studentIds.push(pupil.studentId);
    studentUserIds.push(pupil.userId);
    pupilId = pupil.studentId;

    // Enrolled in BOTH subjects, so the boundary cannot be explained away by
    // the pupil simply not existing in the other teacher's class.
    await enrolStudent(app, pupil.studentId, mathsFixture, admin.userId);
    await enrolStudent(app, pupil.studentId, englishFixture, admin.userId);

    mathsTeacherToken = (await login(app, maths.phone)).accessToken;
    englishTeacherToken = (await login(app, english.phone)).accessToken;
    adminToken = (await login(app, admin.phone)).accessToken;

    for (const [token, fixture] of [
      [mathsTeacherToken, mathsFixture],
      [englishTeacherToken, englishFixture],
    ] as const) {
      const created = await request(app.getHttpServer())
        .post('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          courseOfferingId: fixture.offeringId,
          sessionDate: '3200-09-15',
          startTime: '08:00',
          endTime: '08:40',
        })
        .expect(201);
      sessionIdByOffering.set(fixture.offeringId, created.body.id);
    }
  });

  afterAll(async () => {
    for (const fixture of fixtures) await cleanupTeachingFixture(app, fixture);
    await cleanupStudents(app, studentIds, studentUserIds);
    await cleanupStaffProfiles(app, staffIds);
    await cleanupUsers(app, userIds);
    await app.close();
  });

  const mathsSession = (): string => sessionIdByOffering.get(mathsFixture.offeringId) as string;
  const englishSession = (): string => sessionIdByOffering.get(englishFixture.offeringId) as string;

  describe('a teacher sees only their own lessons', () => {
    it('lists the maths lesson for the maths teacher', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/class-sessions?pending=true')
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      const offeringIds = (res.body.data as Array<{ courseOfferingId: string }>).map(
        (s) => s.courseOfferingId,
      );
      expect(offeringIds).toContain(mathsFixture.offeringId);
      expect(offeringIds).not.toContain(englishFixture.offeringId);
    });

    it('refuses the other teacher’s register with 404, not 403', async () => {
      // 403 would confirm the lesson exists and, over enough requests, map the
      // whole timetable (API §4.2.3).
      await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${englishSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(404);
    });

    it('refuses to let a teacher mark the other teacher’s class', async () => {
      await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${englishSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({ marks: [{ studentId: pupilId, status: 'ABSENT' }] })
        .expect(404);
    });

    it('refuses an ADMIN, who does not hold student_attendance.record', async () => {
      // Taking the register is the teacher's job. An admin corrects it after
      // the fact through a different permission.
      const res = await request(app.getHttpServer())
        .get('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('taking the register', () => {
    it('returns the roster with no marks yet', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      expect(res.body.entries).toHaveLength(1);
      expect(res.body.entries[0].firstName).toBe('Akosua');
      expect(res.body.entries[0].status).toBeNull();
    });

    it('records the marks and reflects them on re-reading', async () => {
      await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({ marks: [{ studentId: pupilId, status: 'LATE', minutesLate: 12 }] })
        .expect(200);

      const res = await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      expect(res.body.entries[0].status).toBe('LATE');
      expect(res.body.entries[0].minutesLate).toBe(12);
    });

    it('drops the lesson off the pending list once submitted', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/class-sessions?pending=true')
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      const ids = (res.body.data as Array<{ id: string }>).map((s) => s.id);
      expect(ids).not.toContain(mathsSession());
    });

    it('allows a correction, incrementing the version', async () => {
      await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({ marks: [{ studentId: pupilId, status: 'PRESENT' }] })
        .expect(200);

      const res = await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      expect(res.body.entries[0].status).toBe('PRESENT');
      expect(res.body.entries[0].minutesLate).toBeNull();
      expect(res.body.entries[0].version).toBeGreaterThan(1);
    });
  });

  describe('rejecting nonsense before it reaches the database', () => {
    it('refuses minutes late on a PRESENT mark', async () => {
      const res = await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({ marks: [{ studentId: pupilId, status: 'PRESENT', minutesLate: 5 }] })
        .expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses the same pupil twice in one register', async () => {
      await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({
          marks: [
            { studentId: pupilId, status: 'PRESENT' },
            { studentId: pupilId, status: 'ABSENT' },
          ],
        })
        .expect(400);
    });

    it('refuses a pupil who is not enrolled, rather than dropping them quietly', async () => {
      const stranger = await createStudent(app, mathsFixture.levelId, 'Stranger');
      studentIds.push(stranger.studentId);
      studentUserIds.push(stranger.userId);

      const res = await request(app.getHttpServer())
        .put(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .send({ marks: [{ studentId: stranger.studentId, status: 'PRESENT' }] })
        .expect(422);

      expect(res.body.detail).toContain('not enrolled');
    });
  });

  describe('ending an assignment revokes access immediately', () => {
    it('stops the teacher reaching a register they no longer teach', async () => {
      // The reason the guard reads live rows on every request rather than
      // trusting what the token said when it was issued.
      await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);

      await unassignTeacher(app, mathsAssignmentId);

      // Same token, next request.
      await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(404);

      const res = await request(app.getHttpServer())
        .get('/api/v1/class-sessions')
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);
      expect(res.body.data).toEqual([]);

      // Re-assigning restores it, proving the revocation was not incidental.
      await assignTeacher(app, mathsFixture.offeringId, mathsTeacherId);
      await request(app.getHttpServer())
        .get(`/api/v1/class-sessions/${mathsSession()}/register`)
        .set('Authorization', `Bearer ${mathsTeacherToken}`)
        .expect(200);
    });
  });
});
