/**
 * Step-up — re-confirming identity before a retroactive action (§4.1.4).
 *
 * The route under test is grading scale management, and it is the right one to
 * test against: changing how scores become grades restates every result the
 * scale has ever graded. Holding SUPERADMIN is not enough; the caller has to
 * prove within the last ten minutes that they are still the person holding it.
 *
 * The property that matters most is the last describe block: STEP-UP RAISES
 * ONE SESSION, NOT AN ACCOUNT. Re-confirming in one browser must not silently
 * raise the privilege of every other session the account has open — including
 * one an attacker is sitting on.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  login,
  TEST_PASSWORD,
} from './harness';

describe('Step-up (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const userIds: string[] = [];
  const createdScaleIds: string[] = [];

  let superToken: string;
  let superPhone: string;
  let superId: string;
  let adminToken: string;

  /** A WASSCE-shaped scale, with the band at 0 the database insists on. */
  const validScale = (name: string) => ({
    name,
    scaleType: 'GRADE_BANDS' as const,
    passMark: 40,
    bands: [
      { minScore: 80, gradeLabel: 'A1', interpretation: 'Excellent', isPass: true },
      { minScore: 60, gradeLabel: 'C4', interpretation: 'Credit', isPass: true },
      { minScore: 40, gradeLabel: 'E8', interpretation: 'Pass', isPass: true },
      { minScore: 0, gradeLabel: 'F9', interpretation: 'Fail', isPass: false },
    ],
  });

  const stepUp = (token: string, password: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/step-up')
      .set('Authorization', `Bearer ${token}`)
      .send({ method: 'PASSWORD', password });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    const superadmin = await createUserWithRole(app, 'SUPERADMIN');
    const admin = await createUserWithRole(app, 'ADMIN');
    userIds.push(superadmin.userId, admin.userId);
    superId = superadmin.userId;
    superPhone = superadmin.phone;

    superToken = (await login(app, superadmin.phone)).accessToken;
    adminToken = (await login(app, admin.phone)).accessToken;
  });

  afterAll(async () => {
    try {
      if (createdScaleIds.length > 0) {
        await prisma.gradingScaleBand.deleteMany({
          where: { gradingScaleId: { in: createdScaleIds } },
        });
        await prisma.gradingScale.deleteMany({ where: { id: { in: createdScaleIds } } });
      }
      await cleanupUsers(app, userIds);
    } catch (error) {
      console.warn('teardown:', (error as Error).message);
    } finally {
      await app.close();
    }
  });

  describe('the gate', () => {
    it('refuses a SUPERADMIN who has not re-confirmed', async () => {
      // Holding the permission is not the same as having just proved you are
      // the person who holds it.
      const res = await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(403);

      expect(res.body.code).toBe('STEP_UP_REQUIRED');
    });

    it('refuses an ADMIN outright, before step-up is even considered', async () => {
      // grading_scales.manage is SUPERADMIN-only. The reply must be
      // PERMISSION_DENIED, not STEP_UP_REQUIRED — telling an admin to
      // re-confirm would imply that doing so would work.
      const res = await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);

      expect(res.body.code).toBe('PERMISSION_DENIED');
    });

    it('refuses an ADMIN even after a successful step-up', async () => {
      await stepUp(adminToken, TEST_PASSWORD).expect(200);

      const res = await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('confirming', () => {
    it('rejects the wrong password', async () => {
      const res = await stepUp(superToken, 'not the right password').expect(401);
      expect(res.body.code).toBe('BAD_CREDENTIALS');
    });

    it('records the failure as a login attempt', async () => {
      // An authenticated caller guessing a password here would otherwise have
      // a quieter oracle than the sign-in form.
      const attempts = await prisma.loginAttempt.findMany({
        where: { userId: superId, outcome: 'BAD_CREDENTIALS' },
      });
      expect(attempts.length).toBeGreaterThan(0);
    });

    it('accepts the right password and reports when it expires', async () => {
      const res = await stepUp(superToken, TEST_PASSWORD).expect(200);
      expect(res.body.expiresInSeconds).toBe(600);
      expect(typeof res.body.verifiedAt).toBe('string');
    });

    it('clears the failed-attempt counter on success', async () => {
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: superId },
        select: { failedLoginCount: true },
      });
      expect(user.failedLoginCount).toBe(0);
    });

    it('opens the route it was required for', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
    });
  });

  describe('creating a grading scale', () => {
    it('creates and activates one', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .send(validScale('E2E Step-up WASSCE'))
        .expect(201);

      createdScaleIds.push(res.body.id);
      expect(res.body.status).toBe('ACTIVE');
      expect(res.body.bands).toHaveLength(4);
      // Sorted highest band first, whatever order they arrived in.
      expect(res.body.bands[0].gradeLabel).toBe('A1');
    });

    it('refuses a scale with no band at 0', async () => {
      // A pupil scoring 12 would match no band at all and get no grade. The
      // database refuses this too, on activation; the API says so first, and
      // says why.
      const scale = validScale('E2E No Floor');
      scale.bands = scale.bands.filter((b) => b.minScore !== 0);

      const res = await request(app.getHttpServer())
        .post('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .send(scale)
        .expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses a grade-point scale with a band missing its grade point', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .send({
          name: 'E2E Points, incomplete',
          scaleType: 'GRADE_POINTS',
          passMark: 50,
          bands: [
            { minScore: 70, gradeLabel: 'A', gradePoint: 4, isPass: true },
            { minScore: 0, gradeLabel: 'F', isPass: false },
          ],
        })
        .expect(400);

      // A band with no grade point contributes nothing and the GPA comes out
      // low with no indication why.
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses two bands sharing a grade label', async () => {
      const scale = validScale('E2E Duplicate Label');
      scale.bands[1]!.gradeLabel = 'A1';

      await request(app.getHttpServer())
        .post('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .send(scale)
        .expect(400);
    });

    it('versions a replacement and retires the scale it replaces', async () => {
      // The only sanctioned way to change how scores become grades. Editing
      // the old scale in place would restate report cards already issued.
      const replacement = {
        ...validScale('E2E Step-up WASSCE v2'),
        supersedesId: createdScaleIds[0],
      };

      const res = await request(app.getHttpServer())
        .post('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .send(replacement)
        .expect(201);

      createdScaleIds.push(res.body.id);
      expect(res.body.version).toBe(2);
      expect(res.body.supersedesId).toBe(createdScaleIds[0]);

      const previous = await prisma.gradingScale.findUniqueOrThrow({
        where: { id: createdScaleIds[0] as string },
        select: { status: true },
      });
      // Retired, not deleted: everything already graded still points at it.
      expect(previous.status).toBe('RETIRED');
    });
  });

  describe('step-up raises one SESSION, not an account', () => {
    it('leaves a second session of the same user still gated', async () => {
      // THE POINT OF THE WHOLE MECHANISM. If re-confirming in one browser
      // raised every session the account has open, an attacker holding a
      // stolen token would be handed the privilege by the real user's
      // perfectly ordinary action.
      const second = await login(app, superPhone);

      const res = await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${second.accessToken}`)
        .expect(403);
      expect(res.body.code).toBe('STEP_UP_REQUIRED');

      // And the first session is still fine, so this is not simply both
      // sessions having expired.
      await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
    });

    it('goes stale on its own, without anyone revoking it', async () => {
      // Backdated past the ten-minute window rather than waiting for it. The
      // guard compares against the stored timestamp, so this is the same code
      // path a real expiry takes.
      await prisma.authSession.updateMany({
        where: { userId: superId, revokedAt: null },
        data: { stepUpVerifiedAt: new Date(Date.now() - 11 * 60 * 1000) },
      });

      const res = await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(403);
      expect(res.body.code).toBe('STEP_UP_REQUIRED');
    });

    it('can be re-confirmed afterwards', async () => {
      await stepUp(superToken, TEST_PASSWORD).expect(200);
      await request(app.getHttpServer())
        .get('/api/v1/grading-scales')
        .set('Authorization', `Bearer ${superToken}`)
        .expect(200);
    });
  });
});
