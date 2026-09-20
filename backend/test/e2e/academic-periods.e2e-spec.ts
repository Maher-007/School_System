/**
 * Academic periods — terms and semesters, and the cross-level boundary.
 *
 * Two things under test that matter beyond CRUD:
 *
 *   1. CROSS-LEVEL ISOLATION. This system is single-institution by design
 *      (assumption A1), so the boundary that exists is between levels. An
 *      "SHS Admin" manages their own level's terms and must be refused
 *      another level's — including when they simply omit the filter.
 *   2. The period model is DERIVED from the level, never taken from the
 *      caller, so a client cannot mismatch it.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  cleanupAcademicYearByName,
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  createUserWithScopedRole,
  ensureLevel,
  login,
} from './harness';

/**
 * Spans today, so the "current period" derivation has something to find, and
 * sits outside the random range the academic-years suite draws from, so the
 * two cannot collide on the no-overlap constraint.
 */
const YEAR_NAME = '2026/2027';
const YEAR_START = '2026-09-01';
const YEAR_END = '2027-07-31';

describe('Academic periods (e2e)', () => {
  let app: INestApplication;
  const userIds: string[] = [];

  let adminToken: string;
  let jhsAdminToken: string;
  let jhsLevelId: string;
  let uniLevelId: string;
  let yearId: string;

  const createPeriod = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/academic-periods')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();

    jhsLevelId = await ensureLevel(app, 'E2E-JHS', 'TERM', 'E2E Junior High');
    uniLevelId = await ensureLevel(app, 'E2E-UNI', 'SEMESTER', 'E2E University');

    const admin = await createUserWithRole(app, 'ADMIN');
    const jhsAdmin = await createUserWithScopedRole(app, 'ADMIN', 'LEVEL', jhsLevelId);
    userIds.push(admin.userId, jhsAdmin.userId);

    adminToken = (await login(app, admin.phone)).accessToken;
    jhsAdminToken = (await login(app, jhsAdmin.phone)).accessToken;

    await cleanupAcademicYearByName(app, YEAR_NAME);
    const year = await request(app.getHttpServer())
      .post('/api/v1/academic-years')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: YEAR_NAME, startDate: YEAR_START, endDate: YEAR_END })
      .expect(201);
    yearId = year.body.id;
  });

  afterAll(async () => {
    await cleanupAcademicYearByName(app, YEAR_NAME);
    await cleanupUsers(app, userIds);
    await app.close();
  });

  describe('creation', () => {
    it('derives the period model from the level rather than the caller', async () => {
      const res = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: jhsLevelId,
        sequence: 1,
        name: 'Term 1',
        startDate: '2026-09-01',
        endDate: '2026-12-18',
      }).expect(201);

      // The request never mentioned a period type.
      expect(res.body.periodType).toBe('TERM');
      expect(res.body.status).toBe('PLANNED');
    });

    it('gives a semester level semesters, from the same endpoint', async () => {
      const res = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: uniLevelId,
        sequence: 1,
        name: 'Semester 1',
        startDate: '2026-09-01',
        endDate: '2027-01-15',
      }).expect(201);

      expect(res.body.periodType).toBe('SEMESTER');
    });

    it('allows two levels to run overlapping periods', async () => {
      // JHS Term 1 and University Semester 1 above overlap in time. That is
      // normal and must be permitted; only same-level overlap is forbidden.
      const periods = await request(app.getHttpServer())
        .get(`/api/v1/academic-periods?academicYearId=${yearId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(periods.body.data.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('cross-level isolation', () => {
    it('refuses a level-scoped admin creating a period for another level', async () => {
      const res = await createPeriod(jhsAdminToken, {
        academicYearId: yearId,
        levelId: uniLevelId,
        sequence: 2,
        name: 'Not Mine',
        startDate: '2027-02-01',
        endDate: '2027-06-30',
      }).expect(403);

      expect(res.body.code).toBe('OUT_OF_SCOPE');
    });

    it('allows a level-scoped admin to manage their own level', async () => {
      const res = await createPeriod(jhsAdminToken, {
        academicYearId: yearId,
        levelId: jhsLevelId,
        sequence: 2,
        name: 'Term 2',
        startDate: '2027-01-08',
        endDate: '2027-04-02',
      }).expect(201);

      expect(res.body.levelId).toBe(jhsLevelId);
    });

    it('narrows the list to their own level even with no filter', async () => {
      // The difference between a filter and a boundary: omitting levelId must
      // not widen what a scoped administrator can see.
      const res = await request(app.getHttpServer())
        .get('/api/v1/academic-periods')
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(200);

      const levelIds = (res.body.data as Array<{ levelId: string }>).map((p) => p.levelId);
      expect(levelIds.length).toBeGreaterThan(0);
      expect(new Set(levelIds)).toEqual(new Set([jhsLevelId]));
    });

    it('ignores an attempt to widen the list by naming another level', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/academic-periods?levelId=${uniLevelId}`)
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(200);

      const levelIds = (res.body.data as Array<{ levelId: string }>).map((p) => p.levelId);
      expect(levelIds.every((id) => id === jhsLevelId)).toBe(true);
    });
  });

  describe('date and model constraints', () => {
    it('refuses two periods of the same level overlapping', async () => {
      const res = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: jhsLevelId,
        sequence: 3,
        name: 'Overlaps Term 1',
        startDate: '2026-11-01',
        endDate: '2026-12-31',
      }).expect(409);

      expect(res.body.detail).toContain('overlap');
    });

    it('refuses a period falling outside its academic year', async () => {
      const res = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: uniLevelId,
        sequence: 3,
        name: 'Runs Past The Year',
        startDate: '2027-05-01',
        endDate: '2028-01-31',
      }).expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('refuses a summer session on a term-based level', async () => {
      const res = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: jhsLevelId,
        sequence: 4,
        name: 'Summer',
        kind: 'SUMMER',
        startDate: '2027-05-01',
        endDate: '2027-06-30',
      }).expect(400);

      expect(res.body.detail).toContain('semester');
    });
  });

  describe('current period', () => {
    it('derives the current period from today rather than a stored flag', async () => {
      // Term 1 above spans today. A stored "is current" flag would need a job
      // to advance it and would be silently wrong the moment that job failed.
      const res = await request(app.getHttpServer())
        .get(`/api/v1/academic-periods/current?levelId=${jhsLevelId}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(res.body.name).toBe('Term 1');
      expect(res.body.levelId).toBe(jhsLevelId);
    });

    it('says so plainly when no period covers today', async () => {
      // A vacation, or periods not yet set up. Either way the reader can act.
      const res = await request(app.getHttpServer())
        .get(`/api/v1/academic-periods/current?levelId=${uniLevelId}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect([200, 404]).toContain(res.status);
      if (res.status === 404) expect(res.body.detail).toContain('today');
    });
  });

  describe('status transitions', () => {
    it('moves PLANNED to OPEN but refuses PLANNED straight to CLOSED', async () => {
      const created = await createPeriod(adminToken, {
        academicYearId: yearId,
        levelId: uniLevelId,
        sequence: 2,
        name: 'Semester 2',
        startDate: '2027-02-01',
        endDate: '2027-06-30',
      }).expect(201);

      const setStatus = (status: string) =>
        request(app.getHttpServer())
          .post(`/api/v1/academic-periods/${created.body.id}/status`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ status });

      // Skipping straight to CLOSED would strand marks entry.
      const skipped = await setStatus('CLOSED').expect(409);
      expect(skipped.body.code).toBe('STATE_INVALID');

      const opened = await setStatus('OPEN').expect(200);
      expect(opened.body.status).toBe('OPEN');
    });
  });
});
