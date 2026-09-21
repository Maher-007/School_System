/**
 * Marks and results — the arithmetic, and the boundary around it.
 *
 * Two teachers, two subjects, three pupils. The grading maths is proven on its
 * own in test/unit/grading.spec.ts; what this file proves is that the numbers
 * survive the round trip through the database and the authorization layer —
 * and that a teacher can only mark their own class.
 *
 * The marks used throughout are chosen so the expected totals can be checked
 * by hand: with CA out of 30 weighted 30%, and an exam out of 100 weighted
 * 70%, a pupil on 24 and 65 earns 24.0 + 45.5 = 69.5, which rounds to 70.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  assignTeacher,
  cleanupMarking,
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
  setUpMarking,
  unassignTeacher,
  type MarkingFixture,
  type TeachingFixture,
} from './harness';

describe('Marks and results (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const userIds: string[] = [];
  const staffIds: string[] = [];
  const studentIds: string[] = [];
  const studentUserIds: string[] = [];

  let mathsFixture: TeachingFixture;
  let englishFixture: TeachingFixture;
  let mathsMarking: MarkingFixture;
  let englishMarking: MarkingFixture;

  let mathsToken: string;
  let englishToken: string;
  let adminToken: string;

  let mathsTeacherId: string;
  let mathsAssignmentId: string;

  /** Ama, Kofi and Esi. Ama and Esi end up tied, on purpose. */
  let ama: string;
  let kofi: string;
  let esi: string;

  const CA = (): string => mathsMarking.componentIdByCode.CA as string;
  const EXAM = (): string => mathsMarking.componentIdByCode.EXAM as string;

  const url = (suffix = ''): string =>
    `/api/v1/course-offerings/${mathsFixture.offeringId}${suffix}`;

  const putMarks = (token: string, marks: unknown[]) =>
    request(app.getHttpServer())
      .put(url('/marks'))
      .set('Authorization', `Bearer ${token}`)
      .send({ marks });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    const levelId = await ensureLevel(app, 'E2E-MARKS-JHS', 'TERM', 'E2E Marks Junior High');

    const maths = await createUserWithRole(app, 'TEACHER');
    const english = await createUserWithRole(app, 'TEACHER');
    const admin = await createUserWithRole(app, 'ADMIN');
    userIds.push(maths.userId, english.userId, admin.userId);
    mathsTeacherId = maths.userId;

    await makeStaff(app, maths.userId);
    await makeStaff(app, english.userId);
    staffIds.push(maths.userId, english.userId);

    mathsFixture = await createTeachingFixture(app, levelId, 'MRK-MATHS');
    englishFixture = await createTeachingFixture(app, levelId, 'MRK-ENG');

    mathsMarking = await setUpMarking(app, mathsFixture, admin.userId);
    englishMarking = await setUpMarking(app, englishFixture, admin.userId);

    mathsAssignmentId = await assignTeacher(app, mathsFixture.offeringId, maths.userId);
    await assignTeacher(app, englishFixture.offeringId, english.userId);

    for (const name of ['Ama', 'Kofi', 'Esi']) {
      const pupil = await createStudent(app, levelId, name);
      studentIds.push(pupil.studentId);
      studentUserIds.push(pupil.userId);
      await enrolStudent(app, pupil.studentId, mathsFixture, admin.userId);
    }
    [ama, kofi, esi] = studentIds as [string, string, string];

    mathsToken = (await login(app, maths.phone)).accessToken;
    englishToken = (await login(app, english.phone)).accessToken;
    adminToken = (await login(app, admin.phone)).accessToken;
  });

  /**
   * Teardown must not assume setup succeeded.
   *
   * When `beforeAll` threw, the fixtures were undefined and the first cleanup
   * call threw too — so `app.close()` never ran and jest sat on open handles
   * until it was killed. A real failure presented as a hang with no output,
   * which cost far more than the bug did. Each step is now independent and the
   * app is closed in a finally, so the suite always reports what went wrong.
   */
  afterAll(async () => {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['maths marking', () => cleanupMarking(app, mathsFixture, mathsMarking)],
      ['english marking', () => cleanupMarking(app, englishFixture, englishMarking)],
      ['maths fixture', () => cleanupTeachingFixture(app, mathsFixture)],
      ['english fixture', () => cleanupTeachingFixture(app, englishFixture)],
      ['students', () => cleanupStudents(app, studentIds, studentUserIds)],
      ['staff profiles', () => cleanupStaffProfiles(app, staffIds)],
      ['users', () => cleanupUsers(app, userIds)],
    ];

    try {
      for (const [what, run] of steps) {
        try {
          await run();
        } catch (error) {
          // Reported, not rethrown: one stubborn row must not strand the rest
          // of the teardown, and the message is worth seeing.
          console.warn(`teardown: could not clean up ${what}:`, (error as Error).message);
        }
      }
    } finally {
      await app.close();
    }
  });

  describe('the marks grid', () => {
    it('shows the scheme’s components and every enrolled pupil', async () => {
      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      expect(res.body.components.map((c: { code: string }) => c.code)).toEqual(['CA', 'EXAM']);
      expect(res.body.components[0]).toMatchObject({ weightPercent: 30, maxRawScore: 30 });
      expect(res.body.rows).toHaveLength(3);
      expect(res.body.rows[0].total).toBeNull();
      expect(res.body.submitted).toBe(false);
    });

    it('refuses the other teacher’s grid with 404, not 403', async () => {
      // 403 would confirm the subject exists and, over enough requests, map
      // the whole timetable (API §4.2.3).
      await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${englishToken}`)
        .expect(404);
    });

    it('refuses an ADMIN, who reads marks but does not enter them', async () => {
      // ADMIN holds marks.read ANY_IN_SCOPE. This route is declared ASSIGNED,
      // and the guard requires the route's condition to match the grant — so
      // holding the permission under a different condition is not enough.
      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('entering marks', () => {
    it('computes the weighted total and the grade', async () => {
      await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 24 },
        { studentId: ama, assessmentComponentId: EXAM(), rawScore: 65 },
      ]).expect(200);

      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const row = res.body.rows.find((r: { studentId: string }) => r.studentId === ama);
      // 24/30 * 30 = 24.0, 65/100 * 70 = 45.5, total 69.5 -> 70 -> B2.
      expect(row.total).toBe(70);
      expect(row.gradeLabel).toBe('B2');
    });

    it('leaves a pupil with marks outstanding without a total', async () => {
      await putMarks(mathsToken, [
        { studentId: kofi, assessmentComponentId: CA(), rawScore: 30 },
      ]).expect(200);

      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const row = res.body.rows.find((r: { studentId: string }) => r.studentId === kofi);
      // Not 30. Treating the unmarked exam as zero would send a failing grade
      // home for a paper nobody has marked yet.
      expect(row.total).toBeNull();
      expect(row.gradeLabel).toBeNull();
      expect(row.position).toBeNull();
    });

    it('ranks the class, and gives tied pupils the same position', async () => {
      await putMarks(mathsToken, [
        { studentId: kofi, assessmentComponentId: EXAM(), rawScore: 100 },
        { studentId: esi, assessmentComponentId: CA(), rawScore: 24 },
        { studentId: esi, assessmentComponentId: EXAM(), rawScore: 65 },
      ]).expect(200);

      const res = await request(app.getHttpServer())
        .get(url('/results'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const byStudent = new Map(
        (res.body.data as Array<{ studentId: string }>).map((r) => [r.studentId, r]),
      );

      // Kofi: 30/30 and 100/100 -> 100, first.
      expect(byStudent.get(kofi)).toMatchObject({ position: 1, positionTied: false });
      // Ama and Esi both on 70: second EQUAL, not second and third.
      expect(byStudent.get(ama)).toMatchObject({ position: 2, positionTied: true });
      expect(byStudent.get(esi)).toMatchObject({ position: 2, positionTied: true });
    });

    it('recomputes everyone when one mark changes, because position is relative', async () => {
      // Dropping Esi's exam to 20 must move her down AND untie Ama, who has
      // not been touched. Recomputing only the changed row would leave Ama
      // flagged as tied with nobody.
      await putMarks(mathsToken, [
        { studentId: esi, assessmentComponentId: EXAM(), rawScore: 20 },
      ]).expect(200);

      const res = await request(app.getHttpServer())
        .get(url('/results'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const byStudent = new Map(
        (res.body.data as Array<{ studentId: string }>).map((r) => [r.studentId, r]),
      );
      expect(byStudent.get(ama)).toMatchObject({ position: 2, positionTied: false });
      expect(byStudent.get(esi)).toMatchObject({ position: 3, positionTied: false });

      // Put her back for the tests that follow.
      await putMarks(mathsToken, [
        { studentId: esi, assessmentComponentId: EXAM(), rawScore: 65 },
      ]).expect(200);
    });

    it('records every change, so a disputed mark has a history', async () => {
      const mark = await prisma.mark.findFirstOrThrow({
        where: { assessmentComponentId: EXAM(), enrollment: { studentId: esi } },
        select: { id: true },
      });

      const revisions = await prisma.markRevision.findMany({
        where: { markId: mark.id },
        orderBy: { createdAt: 'asc' },
        select: { oldRawScore: true, newRawScore: true, phase: true },
      });

      // Entered 65, changed to 20, changed back to 65.
      expect(revisions.map((r) => r.newRawScore?.toNumber())).toEqual([65, 20, 65]);
      expect(revisions[1]?.oldRawScore?.toNumber()).toBe(65);
      expect(revisions.every((r) => r.phase === 'BEFORE_PUBLICATION')).toBe(true);
    });
  });

  describe('refusing marks that cannot be right', () => {
    it('refuses a score above the component’s maximum', async () => {
      const res = await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 35 },
      ]).expect(422);

      // 35 out of 30 is not a generous mark, it is a typo.
      expect(res.body.detail).toContain('above the maximum');
    });

    it('refuses both a score and a code on the same mark', async () => {
      const res = await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 10, specialCode: 'ABSENT' },
      ]).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses neither a score nor a code', async () => {
      await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA() },
      ]).expect(400);
    });

    it('refuses a pupil who is not enrolled, rather than dropping them quietly', async () => {
      const stranger = await createStudent(app, mathsFixture.levelId, 'Stranger');
      studentIds.push(stranger.studentId);
      studentUserIds.push(stranger.userId);

      const res = await putMarks(mathsToken, [
        { studentId: stranger.studentId, assessmentComponentId: CA(), rawScore: 10 },
      ]).expect(422);
      expect(res.body.detail).toContain('not enrolled');
    });

    it('refuses a component belonging to another subject’s scheme', async () => {
      // Same shape, same code, different scheme. Without the check this would
      // insert cleanly and land in a total nobody could explain.
      const res = await putMarks(mathsToken, [
        {
          studentId: ama,
          assessmentComponentId: englishMarking.componentIdByCode.CA,
          rawScore: 10,
        },
      ]).expect(422);
      expect(res.body.detail).toContain('does not belong to this subject');
    });

    it('refuses the same pupil twice for the same component', async () => {
      await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 10 },
        { studentId: ama, assessmentComponentId: CA(), rawScore: 20 },
      ]).expect(400);
    });

    it('saves nothing at all when one mark in the batch is bad', async () => {
      // All or nothing: "38 of 40 marks saved" leaves the teacher with no way
      // to find the other two.
      const before = await prisma.mark.count({
        where: { courseOfferingId: mathsFixture.offeringId },
      });

      await putMarks(mathsToken, [
        { studentId: kofi, assessmentComponentId: CA(), rawScore: 12 },
        { studentId: kofi, assessmentComponentId: EXAM(), rawScore: 400 },
      ]).expect(422);

      const after = await prisma.mark.count({
        where: { courseOfferingId: mathsFixture.offeringId },
      });
      expect(after).toBe(before);

      const kofiCa = await prisma.mark.findFirstOrThrow({
        where: { assessmentComponentId: CA(), enrollment: { studentId: kofi } },
        select: { rawScore: true },
      });
      expect(kofiCa.rawScore?.toNumber()).toBe(30);
    });

    it('refuses a teacher marking the other teacher’s class', async () => {
      await request(app.getHttpServer())
        .put(`/api/v1/course-offerings/${englishFixture.offeringId}/marks`)
        .set('Authorization', `Bearer ${mathsToken}`)
        .send({ marks: [{ studentId: ama, assessmentComponentId: CA(), rawScore: 10 }] })
        .expect(404);
    });
  });

  describe('submitting the results', () => {
    it('refuses while any pupil still has marks outstanding', async () => {
      const outstanding = await createStudent(app, mathsFixture.levelId, 'Yaa');
      studentIds.push(outstanding.studentId);
      studentUserIds.push(outstanding.userId);
      await enrolStudent(app, outstanding.studentId, mathsFixture, mathsTeacherId);

      const res = await request(app.getHttpServer())
        .post(url('/results/submit'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .send({})
        .expect(422);

      // The point of the step: the missing marks have to be faced here rather
      // than surfacing as a blank cell on a printed report card.
      expect(res.body.detail).toContain('outstanding');

      await putMarks(mathsToken, [
        { studentId: outstanding.studentId, assessmentComponentId: CA(), rawScore: 18 },
        { studentId: outstanding.studentId, assessmentComponentId: EXAM(), rawScore: 55 },
      ]).expect(200);
    });

    it('submits once every pupil has a total, and records who did it', async () => {
      const res = await request(app.getHttpServer())
        .post(url('/results/submit'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .send({ remarks: [{ studentId: ama, remark: 'A steady term. Keep it up.' }] })
        .expect(200);

      expect(res.body.submitted).toBe(4);

      const results = await prisma.courseResult.findMany({
        where: { courseOfferingId: mathsFixture.offeringId },
        select: { status: true, submittedById: true, studentId: true, teacherRemark: true },
      });

      expect(results.every((r) => r.status === 'SUBMITTED')).toBe(true);
      expect(results.every((r) => r.submittedById === mathsTeacherId)).toBe(true);
      expect(results.find((r) => r.studentId === ama)?.teacherRemark).toBe(
        'A steady term. Keep it up.',
      );
    });

    it('still allows a correction, because SUBMITTED is not published', async () => {
      // Parents see the report card (§14), not this table. Until publication a
      // teacher can still fix a mark they mis-keyed.
      await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 27 },
      ]).expect(200);

      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const row = res.body.rows.find((r: { studentId: string }) => r.studentId === ama);
      // 27/30 * 30 = 27.0, plus 45.5 = 72.5 -> 73.
      expect(row.total).toBe(73);
    });

    it('refuses an ADMIN, who does not hold results.submit under ASSIGNED', async () => {
      await request(app.getHttpServer())
        .post(url('/results/submit'))
        .set('Authorization', `Bearer ${adminToken}`)
        .send({})
        .expect(403);
    });
  });

  describe('a dropped pupil leaves the grid', () => {
    it('stops counting towards positions once they drop the subject', async () => {
      const dropped = await prisma.courseEnrollment.findFirstOrThrow({
        where: { courseOfferingId: mathsFixture.offeringId, studentId: esi },
        select: { id: true },
      });

      await prisma.courseEnrollment.update({
        where: { id: dropped.id },
        data: { status: 'DROPPED', droppedAt: new Date(), dropReason: 'Moved to another set' },
      });

      const res = await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      const ids = (res.body.rows as Array<{ studentId: string }>).map((r) => r.studentId);
      expect(ids).not.toContain(esi);
      // Someone who left in week three should not sit in the grid collecting
      // zeros and depressing everyone else's position.
      expect(ids).toContain(ama);
    });
  });

  describe('ending the assignment revokes marking rights', () => {
    it('stops the teacher reaching a grid they no longer teach', async () => {
      await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);

      await unassignTeacher(app, mathsAssignmentId);

      // Same token, next request. The guard resolves assignments from live
      // rows precisely so a teacher who hands a class over cannot keep marking.
      await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(404);

      await putMarks(mathsToken, [
        { studentId: ama, assessmentComponentId: CA(), rawScore: 1 },
      ]).expect(404);

      // Re-assigned, so the teardown below can still reach its own fixtures.
      await assignTeacher(app, mathsFixture.offeringId, mathsTeacherId);
      await request(app.getHttpServer())
        .get(url('/marks'))
        .set('Authorization', `Bearer ${mathsToken}`)
        .expect(200);
    });
  });
});
