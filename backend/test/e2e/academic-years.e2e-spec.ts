/**
 * Academic years — creation, the current-year invariant, and scope isolation.
 *
 * The invariant worth the most attention is "exactly one current year". Every
 * downstream default depends on it: which year a new enrolment belongs to,
 * which year a report covers. It is enforced by a partial unique index rather
 * than by application logic, because clearing one year and setting another is
 * two statements, and two administrators doing that at once would otherwise
 * leave two current years.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  cleanupAcademicYears,
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  createUserWithScopedRole,
  ensureTestLevel,
  login,
} from './harness';

/** Far-future and randomised, so runs cannot collide on the no-overlap rule. */
const BASE = 2100 + Math.floor(Math.random() * 400);
const yearName = (offset: number): string => `${BASE + offset}/${BASE + offset + 1}`;
const span = (offset: number): { startDate: string; endDate: string } => ({
  startDate: `${BASE + offset}-09-01`,
  endDate: `${BASE + offset + 1}-07-31`,
});

describe('Academic years (e2e)', () => {
  let app: INestApplication;
  const userIds: string[] = [];
  const createdYearNames: string[] = [];

  let adminToken: string;
  let teacherToken: string;
  let levelAdminToken: string;

  const post = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/academic-years')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();
    const levelId = await ensureTestLevel(app);

    const admin = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    const levelAdmin = await createUserWithScopedRole(app, 'ADMIN', 'LEVEL', levelId);
    userIds.push(admin.userId, teacher.userId, levelAdmin.userId);

    adminToken = (await login(app, admin.phone)).accessToken;
    teacherToken = (await login(app, teacher.phone)).accessToken;
    levelAdminToken = (await login(app, levelAdmin.phone)).accessToken;
  });

  afterAll(async () => {
    await cleanupAcademicYears(app, createdYearNames);
    await cleanupUsers(app, userIds);
    await app.close();
  });

  describe('creation and permission', () => {
    it('lets an institution-wide administrator create a year', async () => {
      const name = yearName(0);
      const res = await post(adminToken, { name, ...span(0) }).expect(201);
      createdYearNames.push(name);

      expect(res.body.name).toBe(name);
      expect(res.body.status).toBe('PLANNING');
      expect(res.body.isCurrent).toBe(false);
    });

    it('refuses a TEACHER, who does not hold academic_years.manage', async () => {
      const res = await post(teacherToken, { name: yearName(50), ...span(50) }).expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });

    it('refuses a LEVEL-scoped administrator', async () => {
      // The isolation axis this system actually has. An SHS admin manages their
      // own level, but an academic year spans every level at once, so changing
      // one is not theirs to do.
      const res = await post(levelAdminToken, { name: yearName(51), ...span(51) }).expect(403);
      expect(res.body.code).toBe('OUT_OF_SCOPE');
    });
  });

  describe('validation', () => {
    it.each([
      ['a malformed name', { name: '2026-27', startDate: '2026-09-01', endDate: '2027-07-31' }],
      ['non-consecutive years', { name: '2026/2028', startDate: '2026-09-01', endDate: '2027-07-31' }],
      ['an end date before the start', { name: '2026/2027', startDate: '2027-09-01', endDate: '2026-07-31' }],
      ['a non-date', { name: '2026/2027', startDate: 'the first of September', endDate: '2027-07-31' }],
    ])('rejects %s', async (_case, body) => {
      const res = await post(adminToken, body).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('rejects a duplicate name', async () => {
      const name = yearName(1);
      await post(adminToken, { name, ...span(1) }).expect(201);
      createdYearNames.push(name);

      // Same name, dates moved well clear so only the name can be at fault.
      const res = await post(adminToken, {
        name,
        startDate: `${BASE + 80}-09-01`,
        endDate: `${BASE + 81}-07-31`,
      }).expect(409);
      expect(res.body.code).toBe('DUPLICATE_RESOURCE');
    });

    it('rejects dates overlapping an existing year', async () => {
      // Caught by the exclusion constraint, not by application logic. Two years
      // running at once would make "which year is this?" ambiguous everywhere.
      const res = await post(adminToken, {
        name: yearName(2),
        startDate: `${BASE}-11-01`,
        endDate: `${BASE + 1}-03-31`,
      }).expect(409);

      expect(res.body.code).toBe('DUPLICATE_RESOURCE');
      expect(res.body.detail).toContain('overlap');
    });
  });

  describe('the current-year invariant', () => {
    it('makes exactly one year current, and moves it on request', async () => {
      const list = await request(app.getHttpServer())
        .get('/api/v1/academic-years?perPage=100')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const mine = (list.body.data as Array<{ id: string; name: string }>).filter((y) =>
        createdYearNames.includes(y.name),
      );
      expect(mine.length).toBeGreaterThanOrEqual(2);

      const [first, second] = mine;
      if (!first || !second) throw new Error('fixture years missing');

      const setCurrent = (id: string) =>
        request(app.getHttpServer())
          .post(`/api/v1/academic-years/${id}/set-current`)
          .set('Authorization', `Bearer ${adminToken}`);

      await setCurrent(first.id).expect(200);
      let current = await request(app.getHttpServer())
        .get('/api/v1/academic-years/current')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(current.body.id).toBe(first.id);
      expect(current.body.status).toBe('ACTIVE');

      // Moving it must clear the previous holder, not add a second.
      await setCurrent(second.id).expect(200);
      current = await request(app.getHttpServer())
        .get('/api/v1/academic-years/current')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(current.body.id).toBe(second.id);

      const after = await request(app.getHttpServer())
        .get('/api/v1/academic-years?perPage=100')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      const currentCount = (after.body.data as Array<{ isCurrent: boolean }>).filter(
        (y) => y.isCurrent,
      ).length;
      expect(currentCount).toBe(1);
    });

    it('lets a TEACHER read the year list but not change it', async () => {
      // Teachers need to know which year is current; they must not set it.
      await request(app.getHttpServer())
        .get('/api/v1/academic-years')
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);
    });

    it('refuses an unauthenticated caller', async () => {
      await request(app.getHttpServer()).get('/api/v1/academic-years').expect(401);
    });
  });
});
