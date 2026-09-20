/**
 * Course catalogue — the credit-hours rule and the cross-level boundary.
 *
 * The rule under test is schema §3.1's other half: a University course carries
 * GPA weight and must declare credit hours; a JHS subject has no such concept
 * and must not pretend to. It is written in the database as an equivalence, so
 * neither direction can be forgotten, and both directions are tested here.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  cleanupCourses,
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  createUserWithScopedRole,
  ensureLevel,
  login,
} from './harness';

const SUFFIX = Math.floor(1000 + Math.random() * 8999).toString();
const code = (stem: string): string => `${stem}${SUFFIX}`;

describe('Course catalogue (e2e)', () => {
  let app: INestApplication;
  const userIds: string[] = [];
  const createdCodes: string[] = [];

  let adminToken: string;
  let teacherToken: string;
  let jhsAdminToken: string;
  let jhsLevelId: string;
  let uniLevelId: string;

  const createCourse = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/courses')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();

    jhsLevelId = await ensureLevel(app, 'E2E-JHS', 'TERM', 'E2E Junior High');
    uniLevelId = await ensureLevel(app, 'E2E-UNI', 'SEMESTER', 'E2E University');

    const admin = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    const jhsAdmin = await createUserWithScopedRole(app, 'ADMIN', 'LEVEL', jhsLevelId);
    userIds.push(admin.userId, teacher.userId, jhsAdmin.userId);

    adminToken = (await login(app, admin.phone)).accessToken;
    teacherToken = (await login(app, teacher.phone)).accessToken;
    jhsAdminToken = (await login(app, jhsAdmin.phone)).accessToken;
  });

  afterAll(async () => {
    await cleanupCourses(app, createdCodes);
    await cleanupUsers(app, userIds);
    await app.close();
  });

  describe('the credit-hours rule, in both directions', () => {
    it('accepts a term course with no credit hours', async () => {
      const c = code('MATH');
      const res = await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: c,
        name: 'Mathematics',
        periodsPerWeek: 5,
      }).expect(201);
      createdCodes.push(c);

      expect(res.body.periodType).toBe('TERM');
      expect(res.body.defaultCreditHours).toBeNull();
    });

    it('accepts a semester course with credit hours', async () => {
      const c = code('CSC');
      const res = await createCourse(adminToken, {
        levelId: uniLevelId,
        code: c,
        name: 'Introduction to Computing',
        periodsPerWeek: 3,
        creditHours: 3,
      }).expect(201);
      createdCodes.push(c);

      expect(res.body.periodType).toBe('SEMESTER');
      expect(Number(res.body.defaultCreditHours)).toBe(3);
    });

    it('refuses credit hours on a term course, and says why', async () => {
      const res = await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: code('BAD1'),
        name: 'Term Course With Credits',
        periodsPerWeek: 4,
        creditHours: 3,
      }).expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.detail).toContain('terms');
    });

    it('refuses a semester course without credit hours, and says why', async () => {
      const res = await createCourse(adminToken, {
        levelId: uniLevelId,
        code: code('BAD2'),
        name: 'Semester Course Without Credits',
        periodsPerWeek: 3,
      }).expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.detail).toContain('GPA');
    });
  });

  describe('course codes', () => {
    it('upper-cases the code so lookups are stable', async () => {
      const c = code('eng');
      const res = await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: c,
        name: 'English Language',
        periodsPerWeek: 5,
      }).expect(201);
      createdCodes.push(c.toUpperCase());

      expect(res.body.code).toBe(c.toUpperCase());
    });

    it('refuses a duplicate code within the same level', async () => {
      const c = code('DUP');
      await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: c,
        name: 'First',
        periodsPerWeek: 2,
      }).expect(201);
      createdCodes.push(c);

      const res = await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: c,
        name: 'Second',
        periodsPerWeek: 2,
      }).expect(409);
      expect(res.body.code).toBe('DUPLICATE_RESOURCE');
    });

    it('allows the same code in a different level', async () => {
      // Codes are unique per level, not globally: "MATH" means one thing in
      // JHS and another in a degree programme.
      const c = code('SHARED');
      await createCourse(adminToken, {
        levelId: jhsLevelId,
        code: c,
        name: 'Shared Code, JHS',
        periodsPerWeek: 2,
      }).expect(201);

      await createCourse(adminToken, {
        levelId: uniLevelId,
        code: c,
        name: 'Shared Code, University',
        periodsPerWeek: 2,
        creditHours: 2,
      }).expect(201);

      createdCodes.push(c);
    });
  });

  describe('cross-level isolation', () => {
    it('refuses a level-scoped admin creating a course for another level', async () => {
      const res = await createCourse(jhsAdminToken, {
        levelId: uniLevelId,
        code: code('NOTMINE'),
        name: 'Not Mine',
        periodsPerWeek: 3,
        creditHours: 3,
      }).expect(403);

      expect(res.body.code).toBe('OUT_OF_SCOPE');
    });

    it('hides another level course behind 404 rather than 403', async () => {
      // A 403 would confirm the course exists. Over enough requests that is an
      // enumeration oracle, so absence and denial look identical (API §4.2.3).
      const c = code('HIDDEN');
      const created = await createCourse(adminToken, {
        levelId: uniLevelId,
        code: c,
        name: 'University Only',
        periodsPerWeek: 3,
        creditHours: 3,
      }).expect(201);
      createdCodes.push(c);

      await request(app.getHttpServer())
        .get(`/api/v1/courses/${created.body.id}`)
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(404);

      // The same request from an institution-wide admin succeeds, proving the
      // 404 is about scope and not about the course being missing.
      await request(app.getHttpServer())
        .get(`/api/v1/courses/${created.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });

    it('narrows the list to their own level', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/courses?perPage=100')
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(200);

      const levelIds = (res.body.data as Array<{ levelId: string }>).map((c) => c.levelId);
      expect(levelIds.length).toBeGreaterThan(0);
      expect(new Set(levelIds)).toEqual(new Set([jhsLevelId]));
    });
  });

  describe('permission', () => {
    it('refuses a TEACHER, who does not hold courses.manage', async () => {
      const res = await createCourse(teacherToken, {
        levelId: jhsLevelId,
        code: code('TEACH'),
        name: 'Teacher Attempt',
        periodsPerWeek: 3,
      }).expect(403);

      expect(res.body.code).toBe('PERMISSION_DENIED');
    });

    it('lets a TEACHER read the catalogue', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/courses')
        .set('Authorization', `Bearer ${teacherToken}`)
        .expect(200);
    });
  });
});
