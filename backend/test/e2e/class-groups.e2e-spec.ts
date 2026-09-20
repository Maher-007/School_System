/**
 * Class groups — the class-teacher rule and the cross-level boundary.
 *
 * The rule worth the most attention is that a class teacher must be STAFF.
 * That column is not bookkeeping: the form master signs terminal reports, sees
 * every student in the class, and can message every parent in it at once.
 * Pointing it at an arbitrary user would hand exactly those powers to them.
 *
 * Holding the TEACHER role is not sufficient. A role says what someone may do;
 * a staff profile says the institution employs them. The tests below cover
 * both a role-without-employment and a parent.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  cleanupAcademicYearByName,
  cleanupClassGroups,
  cleanupStaffProfiles,
  cleanupUsers,
  createTestApp,
  createUserWithRole,
  createUserWithScopedRole,
  ensureLevel,
  ensureYearGroup,
  login,
  makeStaff,
} from './harness';

const SUFFIX = Math.floor(1000 + Math.random() * 8999).toString();
const classCode = (stem: string): string => `${stem}${SUFFIX}`;
const YEAR_NAME = '2028/2029';

describe('Class groups (e2e)', () => {
  let app: INestApplication;
  const userIds: string[] = [];
  const staffUserIds: string[] = [];
  const createdCodes: string[] = [];

  let adminToken: string;
  let teacherToken: string;
  let jhsAdminToken: string;

  let jhsLevelId: string;
  let uniLevelId: string;
  let jhsYearGroupId: string;
  let uniYearGroupId: string;
  let yearId: string;

  let staffUserId: string;
  let roleOnlyTeacherId: string;
  let parentUserId: string;

  const createClass = (token: string, body: object) =>
    request(app.getHttpServer())
      .post('/api/v1/class-groups')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();

    jhsLevelId = await ensureLevel(app, 'E2E-JHS', 'TERM', 'E2E Junior High');
    uniLevelId = await ensureLevel(app, 'E2E-UNI', 'SEMESTER', 'E2E University');
    jhsYearGroupId = await ensureYearGroup(app, jhsLevelId, 1, 'JHS1', 'JHS 1');
    uniYearGroupId = await ensureYearGroup(app, uniLevelId, 1, 'L100', 'Level 100');

    const admin = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    const jhsAdmin = await createUserWithScopedRole(app, 'ADMIN', 'LEVEL', jhsLevelId);
    const staffTeacher = await createUserWithRole(app, 'TEACHER');
    const parent = await createUserWithRole(app, 'PARENT');

    userIds.push(admin.userId, teacher.userId, jhsAdmin.userId, staffTeacher.userId, parent.userId);
    roleOnlyTeacherId = teacher.userId;
    parentUserId = parent.userId;

    // Only this one gets an employment record.
    staffUserId = staffTeacher.userId;
    await makeStaff(app, staffUserId);
    staffUserIds.push(staffUserId);

    adminToken = (await login(app, admin.phone)).accessToken;
    teacherToken = (await login(app, teacher.phone)).accessToken;
    jhsAdminToken = (await login(app, jhsAdmin.phone)).accessToken;

    await cleanupAcademicYearByName(app, YEAR_NAME);
    const year = await request(app.getHttpServer())
      .post('/api/v1/academic-years')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: YEAR_NAME, startDate: '2028-09-01', endDate: '2029-07-31' })
      .expect(201);
    yearId = year.body.id;
  });

  afterAll(async () => {
    await cleanupClassGroups(app, createdCodes);
    await cleanupAcademicYearByName(app, YEAR_NAME);
    await cleanupStaffProfiles(app, staffUserIds);
    await cleanupUsers(app, userIds);
    await app.close();
  });

  describe('creation', () => {
    it('derives the level from the year group', async () => {
      const code = classCode('JHS1A');
      const res = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'JHS 1 A',
      }).expect(201);
      createdCodes.push(code);

      // The request never mentioned a level.
      expect(res.body.levelId).toBe(jhsLevelId);
    });

    it('refuses a duplicate class code within the same academic year', async () => {
      const code = classCode('DUPC');
      await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'First',
      }).expect(201);
      createdCodes.push(code);

      const res = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'Second',
      }).expect(409);
      expect(res.body.code).toBe('DUPLICATE_RESOURCE');
    });
  });

  describe('a class teacher must be staff', () => {
    it('accepts a teacher who has an employment record', async () => {
      const code = classCode('WITHCT');
      const res = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'With Class Teacher',
        classTeacherUserId: staffUserId,
      }).expect(201);
      createdCodes.push(code);

      expect(res.body.classTeacherUserId).toBe(staffUserId);
    });

    it('refuses a user who holds the TEACHER role but is not employed', async () => {
      // A role says what someone may do. A staff profile says the institution
      // employs them. This column needs the second.
      const res = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code: classCode('ROLEONLY'),
        name: 'Role Without Employment',
        classTeacherUserId: roleOnlyTeacherId,
      }).expect(400);

      expect(res.body.detail).toContain('staff');
    });

    it('refuses a parent outright', async () => {
      // The case that matters: the form master sees every student in the class
      // and can message every parent in it.
      const res = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code: classCode('PARENTCT'),
        name: 'Parent As Class Teacher',
        classTeacherUserId: parentUserId,
      }).expect(400);

      expect(res.body.detail).toContain('staff');
    });

    it('refuses the same on update, not only on create', async () => {
      const code = classCode('UPDCT');
      const created = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'Update Target',
      }).expect(201);
      createdCodes.push(code);

      await request(app.getHttpServer())
        .patch(`/api/v1/class-groups/${created.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ classTeacherUserId: parentUserId })
        .expect(400);
    });
  });

  describe('cross-level isolation', () => {
    it('refuses a level-scoped admin creating a class in another level', async () => {
      const res = await createClass(jhsAdminToken, {
        academicYearId: yearId,
        yearGroupId: uniYearGroupId,
        code: classCode('NOTMINEC'),
        name: 'Not Mine',
      }).expect(403);

      expect(res.body.code).toBe('OUT_OF_SCOPE');
    });

    it('allows them to manage their own level', async () => {
      const code = classCode('MINE');
      const res = await createClass(jhsAdminToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code,
        name: 'Mine',
      }).expect(201);
      createdCodes.push(code);

      expect(res.body.levelId).toBe(jhsLevelId);
    });

    it('hides another level class behind 404 rather than 403', async () => {
      const code = classCode('UNIONLY');
      const created = await createClass(adminToken, {
        academicYearId: yearId,
        yearGroupId: uniYearGroupId,
        code,
        name: 'University Only',
      }).expect(201);
      createdCodes.push(code);

      await request(app.getHttpServer())
        .get(`/api/v1/class-groups/${created.body.id}`)
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(404);

      // Proving the 404 is about scope, not absence.
      await request(app.getHttpServer())
        .get(`/api/v1/class-groups/${created.body.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });

    it('narrows the list to their own level', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/class-groups?perPage=100')
        .set('Authorization', `Bearer ${jhsAdminToken}`)
        .expect(200);

      const levelIds = (res.body.data as Array<{ levelId: string }>).map((c) => c.levelId);
      expect(levelIds.length).toBeGreaterThan(0);
      expect(new Set(levelIds)).toEqual(new Set([jhsLevelId]));
    });
  });

  describe('permission', () => {
    it('refuses a TEACHER, who does not hold academic_structure.manage', async () => {
      const res = await createClass(teacherToken, {
        academicYearId: yearId,
        yearGroupId: jhsYearGroupId,
        code: classCode('TEACHC'),
        name: 'Teacher Attempt',
      }).expect(403);

      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });
});
