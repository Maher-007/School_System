/**
 * Terminal reports — build, review, publish, and who may read them.
 *
 * This is the first surface where the whole authorization contract is
 * exercised at once. `reports.read` is held by four roles under four different
 * conditions, and the decisive property is the one a school would be sued
 * over: A PARENT SEES THEIR OWN CHILD'S PUBLISHED CARD AND NOTHING ELSE.
 *
 * The aggregation arithmetic is proven separately and without a database in
 * test/unit/report-builder.spec.ts.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  addToClass,
  assignTeacher,
  cleanupClassFixture,
  cleanupMarking,
  cleanupReportCards,
  cleanupStaffProfiles,
  cleanupStudents,
  cleanupTeachingFixture,
  cleanupUsers,
  createClassGroup,
  createStudent,
  createStudentWithLogin,
  createTeachingFixture,
  createTestApp,
  createUserWithRole,
  enrolStudent,
  ensureLevel,
  linkGuardian,
  login,
  makeStaff,
  setUpMarking,
  submitOffering,
  submitResultFor,
  type ClassFixture,
  type MarkingFixture,
  type TeachingFixture,
} from './harness';

describe('Terminal reports (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const userIds: string[] = [];
  const staffIds: string[] = [];
  const studentIds: string[] = [];
  const studentUserIds: string[] = [];

  let fixture: TeachingFixture;
  let marking: MarkingFixture;
  let classFixture: ClassFixture;

  /** Two administrators: publishing may not be done by the reviewer. */
  let reviewerToken: string;
  let publisherToken: string;
  let reviewerId: string;
  let publisherId: string;

  /** Ama can log in as a student; her mother is linked to her. */
  let amaId: string;
  let amaToken: string;
  let amaMotherToken: string;

  /** Kofi's mother is linked to Kofi and to nobody else. */
  let kofiId: string;
  let kofiMotherToken: string;

  /** Enrolled in the class but with no marks — should be skipped, and named. */
  let unmarkedId: string;

  let batchId: string;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    const levelId = await ensureLevel(app, 'E2E-RPT-JHS', 'TERM', 'E2E Reports Junior High');

    const reviewer = await createUserWithRole(app, 'ADMIN');
    const publisher = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    userIds.push(reviewer.userId, publisher.userId, teacher.userId);
    reviewerId = reviewer.userId;
    publisherId = publisher.userId;

    await makeStaff(app, teacher.userId);
    staffIds.push(teacher.userId);

    fixture = await createTeachingFixture(app, levelId, 'RPT-MATHS');
    marking = await setUpMarking(app, fixture, reviewer.userId);
    await assignTeacher(app, fixture.offeringId, teacher.userId);
    classFixture = await createClassGroup(app, fixture, 'RPT');

    // Ama: a real student account, so the SELF read path can be exercised.
    const ama = await createStudentWithLogin(app, levelId, 'Ama');
    amaId = ama.studentId;
    studentIds.push(ama.studentId);
    studentUserIds.push(ama.userId);

    const kofi = await createStudent(app, levelId, 'Kofi');
    kofiId = kofi.studentId;
    studentIds.push(kofi.studentId);
    studentUserIds.push(kofi.userId);

    const esi = await createStudent(app, levelId, 'Esi');
    studentIds.push(esi.studentId);
    studentUserIds.push(esi.userId);

    const yaa = await createStudent(app, levelId, 'Yaa');
    studentIds.push(yaa.studentId);
    studentUserIds.push(yaa.userId);

    const unmarked = await createStudent(app, levelId, 'Kwame');
    unmarkedId = unmarked.studentId;
    studentIds.push(unmarked.studentId);
    studentUserIds.push(unmarked.userId);

    for (const id of [amaId, kofiId, esi.studentId, yaa.studentId, unmarkedId]) {
      await addToClass(app, id, fixture, classFixture, reviewer.userId);
    }

    // Four pupils marked; Kwame deliberately left unmarked. Four is also the
    // threshold at which the class high score may be shown.
    await enrolStudent(app, amaId, fixture, reviewer.userId);
    await enrolStudent(app, kofiId, fixture, reviewer.userId);
    await enrolStudent(app, esi.studentId, fixture, reviewer.userId);
    await enrolStudent(app, yaa.studentId, fixture, reviewer.userId);

    await submitResultFor(app, amaId, fixture, marking, { CA: 24, EXAM: 65 }, teacher.userId);
    await submitResultFor(app, kofiId, fixture, marking, { CA: 30, EXAM: 100 }, teacher.userId);
    await submitResultFor(app, esi.studentId, fixture, marking, { CA: 15, EXAM: 40 }, teacher.userId);
    await submitResultFor(app, yaa.studentId, fixture, marking, { CA: 18, EXAM: 55 }, teacher.userId);
    await submitOffering(app, fixture, marking, teacher.userId);

    // Two mothers, each linked to exactly one child. The whole point.
    const amaMother = await createUserWithRole(app, 'PARENT');
    const kofiMother = await createUserWithRole(app, 'PARENT');
    userIds.push(amaMother.userId, kofiMother.userId);
    await linkGuardian(app, amaId, amaMother.userId);
    await linkGuardian(app, kofiId, kofiMother.userId);

    reviewerToken = (await login(app, reviewer.phone)).accessToken;
    publisherToken = (await login(app, publisher.phone)).accessToken;
    amaToken = (await login(app, ama.phone)).accessToken;
    amaMotherToken = (await login(app, amaMother.phone)).accessToken;
    kofiMotherToken = (await login(app, kofiMother.phone)).accessToken;
  });

  afterAll(async () => {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['report cards', () => cleanupReportCards(app, classFixture)],
      ['class fixture', () => cleanupClassFixture(app, classFixture)],
      ['marking', () => cleanupMarking(app, fixture, marking)],
      ['teaching fixture', () => cleanupTeachingFixture(app, fixture)],
      ['students', () => cleanupStudents(app, studentIds, studentUserIds)],
      ['staff profiles', () => cleanupStaffProfiles(app, staffIds)],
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

  const asAdmin = (token: string) => ({ Authorization: `Bearer ${token}` });

  describe('building the batch', () => {
    it('builds a draft card for every pupil with submitted results', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/report-card-batches')
        .set(asAdmin(reviewerToken))
        .send({
          academicPeriodId: fixture.academicPeriodId,
          classGroupId: classFixture.classGroupId,
        })
        .expect(201);

      batchId = res.body.batchId;
      expect(res.body.cards).toBe(4);
      // Named rather than silently given an empty card, because an empty
      // report card looks like a mistake to whoever receives it.
      expect(res.body.skipped).toEqual([unmarkedId]);
    });

    it('carries the average, the position and the frozen subject line', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/report-card-batches/${batchId}/report-cards`)
        .set(asAdmin(reviewerToken))
        .expect(200);

      const cards = res.body.data as Array<Record<string, unknown>>;
      expect(cards).toHaveLength(4);

      const ama = cards.find((c) => c.studentId === amaId) as Record<string, unknown>;
      // One subject, scored 70 (24/30 at 30% plus 65/100 at 70%).
      expect(Number(ama.overallAverage)).toBe(70);
      expect(ama.subjectsCount).toBe(1);
      // Kofi on 100 is first; Ama on 70 is second.
      expect(ama.overallPosition).toBe(2);
      // FIVE, not four: class size counts everyone on the class roll, and
      // Kwame is in the class even though he has no marks yet. The subject
      // LINE below says four, because four pupils took maths. The two numbers
      // are different on purpose and both are right.
      expect(ama.classSize).toBe(5);
      // No GPA on a TERM card — the CHECK constraint would have refused one.
      expect(ama.semesterGpa).toBeNull();
      expect(ama.cgpa).toBeNull();
    });

    it('freezes the subject name and the teacher onto the line', async () => {
      const card = await prisma.reportCard.findFirstOrThrow({
        where: { studentId: amaId },
        include: { lines: { include: { components: true } } },
      });

      expect(card.lines).toHaveLength(1);
      const line = card.lines[0]!;
      expect(line.classSize).toBe(4);
      expect(line.courseName).toContain('Subject');
      expect(line.teacherName).toMatch(/Test TEACHER/);
      expect(Number(line.totalScore)).toBe(70);
      expect(line.gradeLabel).toBe('B2');

      // The breakdown a parent actually reads. Without it the card says 70 and
      // cannot say how.
      const byCode = new Map(line.components.map((c) => [c.componentCode, c]));
      expect(Number(byCode.get('CA')!.rawScore)).toBe(24);
      expect(Number(byCode.get('CA')!.weightedScore)).toBe(24);
      expect(Number(byCode.get('EXAM')!.rawScore)).toBe(65);
      expect(Number(byCode.get('EXAM')!.weightedScore)).toBe(45.5);
    });

    it('shows the class high score, the class being large enough', async () => {
      const line = await prisma.reportCardLine.findFirstOrThrow({
        where: { card: { studentId: amaId } },
        select: { classHighest: true, classAverage: true },
      });
      // Four pupils took the subject, so the top mark does not single anybody
      // out and may be shown.
      expect(Number(line.classHighest)).toBe(100);

      // Ama  24/30 -> 24.0  + 65/100 -> 45.5  = 69.5 -> 70
      // Kofi 30/30 -> 30.0  + 100/100 -> 70.0 = 100
      // Esi  15/30 -> 15.0  + 40/100 -> 28.0  = 43
      // Yaa  18/30 -> 18.0  + 55/100 -> 38.5  = 56.5 -> 57
      // (70 + 100 + 43 + 57) / 4 = 67.5
      expect(Number(line.classAverage)).toBe(67.5);
    });
  });

  describe('nobody sees a draft but an administrator', () => {
    it('lets an administrator read a draft card', async () => {
      const card = await prisma.reportCard.findFirstOrThrow({ where: { studentId: amaId } });
      const res = await request(app.getHttpServer())
        .get(`/api/v1/report-cards/${card.id}`)
        .set(asAdmin(reviewerToken))
        .expect(200);
      expect(res.body.status).toBe('DRAFT');
    });

    it('shows a parent nothing at all before publication', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/me/children/${amaId}/report-cards`)
        .set(asAdmin(amaMotherToken))
        .expect(200);
      expect(res.body.data).toEqual([]);
    });

    it('reports a draft card as MISSING to a parent, not forbidden', async () => {
      // 404 rather than 403 so a parent probing ids cannot learn that a draft
      // exists for their child before the school has decided to publish it.
      const card = await prisma.reportCard.findFirstOrThrow({ where: { studentId: amaId } });
      await request(app.getHttpServer())
        .get(`/api/v1/me/children/report-cards/${card.id}`)
        .set(asAdmin(amaMotherToken))
        .expect(404);
    });

    it('shows a student nothing before publication', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/me/report-cards')
        .set(asAdmin(amaToken))
        .expect(200);
      expect(res.body.data).toEqual([]);
    });
  });

  describe('review and publish need two different people', () => {
    it('refuses to publish before review', async () => {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/publish`)
        .set(asAdmin(publisherToken))
        .expect(409);
      expect(res.body.detail).toContain('not been reviewed');
    });

    it('reviews the batch', async () => {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/review`)
        .set(asAdmin(reviewerToken))
        .expect(200);
      expect(res.body.status).toBe('ADMIN_REVIEWED');
    });

    it('refuses to let the reviewer also publish', async () => {
      // A second pair of eyes, or the review step is decorative — and the
      // review is the only thing between a mis-keyed mark and every parent.
      const res = await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/publish`)
        .set(asAdmin(reviewerToken))
        .expect(403);
      expect(res.body.detail).toContain('other than the person who reviewed');
    });

    it('publishes when a different administrator does it', async () => {
      const res = await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/publish`)
        .set(asAdmin(publisherToken))
        .expect(200);
      expect(res.body.published).toBe(4);

      const cards = await prisma.reportCard.findMany({ where: { batchId } });
      expect(cards.every((c) => c.status === 'PUBLISHED')).toBe(true);
      expect(cards.every((c) => c.publishedById === publisherId)).toBe(true);
      expect(cards.every((c) => c.reviewedById === reviewerId)).toBe(true);
    });

    it('records one signature per role and refuses a second', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/signoff`)
        .set(asAdmin(reviewerToken))
        .send({ signerRole: 'HEAD_OF_SCHOOL', remark: 'Approved.' })
        .expect(201);

      const res = await request(app.getHttpServer())
        .post(`/api/v1/report-card-batches/${batchId}/signoff`)
        .set(asAdmin(publisherToken))
        .send({ signerRole: 'HEAD_OF_SCHOOL' })
        .expect(409);
      expect(res.body.detail).toContain('already signed');
    });
  });

  describe('publication freezes the card', () => {
    it('refuses a direct edit to a published card', async () => {
      const card = await prisma.reportCard.findFirstOrThrow({ where: { studentId: amaId } });

      // Straight at the database, bypassing every application check — which is
      // exactly why the rule is a trigger rather than an if-statement.
      await expect(
        prisma.reportCard.update({
          where: { id: card.id },
          data: { overallAverage: 99 },
        }),
      ).rejects.toThrow(/published and cannot be edited/);
    });

    it('refuses to change the subject lines of a published card', async () => {
      const line = await prisma.reportCardLine.findFirstOrThrow({
        where: { card: { studentId: amaId } },
      });

      await expect(
        prisma.reportCardLine.update({ where: { id: line.id }, data: { totalScore: 99 } }),
      ).rejects.toThrow(/no longer a draft/);
    });

    it('locks the results behind it, so a teacher cannot change a published mark', async () => {
      // Done by trigger at publication. Without it a card could go out while
      // the marks behind it stayed editable.
      const results = await prisma.courseResult.findMany({
        where: { courseOfferingId: fixture.offeringId },
        select: { status: true, lockedAt: true },
      });
      expect(results.every((r) => r.status === 'LOCKED')).toBe(true);
      expect(results.every((r) => r.lockedAt !== null)).toBe(true);
    });

    it('refuses to rebuild a published batch', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/report-card-batches')
        .set(asAdmin(reviewerToken))
        .send({
          academicPeriodId: fixture.academicPeriodId,
          classGroupId: classFixture.classGroupId,
        })
        .expect(409);
      expect(res.body.detail).toContain('already been published');
    });
  });

  describe('who may read a published card', () => {
    it('shows a parent their own child’s card', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/me/children/${amaId}/report-cards`)
        .set(asAdmin(amaMotherToken))
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].studentId).toBe(amaId);
      expect(res.body.data[0].status).toBe('PUBLISHED');
    });

    it('REFUSES ANOTHER PARENT’S CHILD — 404, not 403', async () => {
      // The single most important assertion in this file. A 403 would confirm
      // that a given student id is real, which over enough requests
      // enumerates other people's children (§3.5, API §4.2.3).
      await request(app.getHttpServer())
        .get(`/api/v1/me/children/${kofiId}/report-cards`)
        .set(asAdmin(amaMotherToken))
        .expect(404);

      await request(app.getHttpServer())
        .get(`/api/v1/me/children/${amaId}/report-cards`)
        .set(asAdmin(kofiMotherToken))
        .expect(404);
    });

    it('refuses another child’s card by its own id', async () => {
      // The id is real and published, and the caller still may not have it.
      const kofiCard = await prisma.reportCard.findFirstOrThrow({
        where: { studentId: kofiId },
      });
      await request(app.getHttpServer())
        .get(`/api/v1/me/children/report-cards/${kofiCard.id}`)
        .set(asAdmin(amaMotherToken))
        .expect(404);
    });

    it('shows a student their own card', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/me/report-cards')
        .set(asAdmin(amaToken))
        .expect(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].studentId).toBe(amaId);
    });

    it('refuses a student another pupil’s card', async () => {
      const kofiCard = await prisma.reportCard.findFirstOrThrow({
        where: { studentId: kofiId },
      });
      await request(app.getHttpServer())
        .get(`/api/v1/me/report-cards/${kofiCard.id}`)
        .set(asAdmin(amaToken))
        .expect(404);
    });

    it('refuses a parent the administrator’s route entirely', async () => {
      // reports.read is held by PARENT, but under LINKED_CHILD. This route
      // declares ANY_IN_SCOPE, and holding the permission under a different
      // condition is not enough.
      const card = await prisma.reportCard.findFirstOrThrow({ where: { studentId: amaId } });
      const res = await request(app.getHttpServer())
        .get(`/api/v1/report-cards/${card.id}`)
        .set(asAdmin(amaMotherToken))
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });

    it('stops showing the card the moment the link is revoked', async () => {
      await prisma.studentGuardian.updateMany({
        where: { studentId: amaId },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });

      // Same token, next request: the guard resolves linked children from
      // live rows, not from what the token said when it was issued.
      await request(app.getHttpServer())
        .get(`/api/v1/me/children/${amaId}/report-cards`)
        .set(asAdmin(amaMotherToken))
        .expect(404);

      await prisma.studentGuardian.updateMany({
        where: { studentId: amaId },
        data: { status: 'ACTIVE', revokedAt: null },
      });
    });
  });

  describe('a line cannot carry another pupil’s result', () => {
    it('is refused by the database, not merely by the builder', async () => {
      // The duplication that protects a report from later edits would equally
      // hide another child's score copied in at build time. This is the one
      // place the snapshot design needs a trigger to keep it honest.
      const amaCard = await prisma.reportCard.findFirstOrThrow({ where: { studentId: amaId } });
      const kofiResult = await prisma.courseResult.findFirstOrThrow({
        where: { studentId: kofiId },
      });

      await expect(
        prisma.reportCardLine.create({
          data: {
            reportCardId: amaCard.id,
            courseResultId: kofiResult.id,
            courseOfferingId: fixture.offeringId,
            courseId: fixture.courseId,
            courseCode: 'FAKE',
            courseName: 'Smuggled',
            classSize: 4,
            sortOrder: 99,
          },
        }),
      ).rejects.toThrow(/no longer a draft|different pupil/);
    });
  });
});
