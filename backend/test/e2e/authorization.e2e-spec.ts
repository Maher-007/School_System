/**
 * Adversarial access tests — 02-api-surface.md §4.2.5.
 *
 * The design treats these as a merge requirement, and the reasoning is that a
 * scoping mistake is invisible in review: the endpoint keeps working, it just
 * returns more than it should. Every test here attempts something a caller
 * must NOT be able to do, and asserts that it fails.
 *
 * SCOPE LIMIT, recorded honestly: the cross-family tests §4.2.5 really cares
 * about — parent A reading parent B's child — cannot be written yet, because
 * `students` and `student_guardians` arrive with schema §6. What is covered
 * here is role-based denial, identity forgery and session theft.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { cleanupUsers, createTestApp, createUserWithRole, login, TEST_PASSWORD } from './harness';

const cookieOf = (setCookie: string): string => setCookie.split(';')[0] ?? '';

const refreshCookieFrom = (headers: Record<string, unknown>): string =>
  cookieOf(
    ((headers['set-cookie'] as string[] | undefined) ?? []).find((c) =>
      c.startsWith('sms_refresh='),
    ) ?? '',
  );

describe('Authorization boundaries (e2e)', () => {
  let app: INestApplication;
  const createdUserIds: string[] = [];

  let adminToken: string;
  let teacherToken: string;
  let studentToken: string;
  let adminAssignmentId: string;

  beforeAll(async () => {
    app = await createTestApp();

    const admin = await createUserWithRole(app, 'ADMIN');
    const teacher = await createUserWithRole(app, 'TEACHER');
    const student = await createUserWithRole(app, 'STUDENT');
    createdUserIds.push(admin.userId, teacher.userId, student.userId);

    adminToken = (await login(app, admin.phone)).accessToken;
    teacherToken = (await login(app, teacher.phone)).accessToken;
    studentToken = (await login(app, student.phone)).accessToken;

    const assignment = await app
      .get(PrismaService)
      .userRoleAssignment.findFirstOrThrow({ where: { userId: admin.userId } });
    adminAssignmentId = assignment.id;
  });

  afterAll(async () => {
    await cleanupUsers(app, createdUserIds);
    await app.close();
  });

  describe('unauthenticated callers are refused', () => {
    it.each(['/api/v1/me', '/api/v1/users'])('rejects %s with no token', async (path) => {
      const res = await request(app.getHttpServer()).get(path).expect(401);
      expect(res.body.code).toBe('NOT_AUTHENTICATED');
    });

    it('rejects a forged token', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/me')
        .set('Authorization', 'Bearer not.a.real.token')
        .expect(401);
      expect(res.body.code).toBeDefined();
    });
  });

  describe('permission is enforced, not merely declared', () => {
    it('lets an ADMIN list users', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/users?limit=5')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it.each([
      ['TEACHER', (): string => teacherToken],
      ['STUDENT', (): string => studentToken],
    ])('refuses %s, which lacks users.read', async (_role, token) => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/users')
        .set('Authorization', `Bearer ${token()}`)
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('a caller cannot assume another user role', () => {
    it('refuses an X-Active-Role naming an assignment belonging to someone else', async () => {
      // The obvious privilege-escalation shortcut: claim the admin's
      // assignment id and see whether the guard takes the header at its word.
      const res = await request(app.getHttpServer())
        .get('/api/v1/users')
        .set('Authorization', `Bearer ${teacherToken}`)
        .set('X-Active-Role', adminAssignmentId)
        .expect(403);
      expect(res.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('response hygiene', () => {
    it('never returns password hashes or token versions', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/users?limit=5')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const body = JSON.stringify(res.body);
      expect(body).not.toContain('passwordHash');
      expect(body).not.toContain('tokenVersion');
      expect(body).not.toContain('argon2');
    });
  });

  describe('input validation', () => {
    it('rejects a local-format phone number with field errors', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({
          firstName: 'Bad',
          lastName: 'Phone',
          mobileE164: '0244123456',
          password: TEST_PASSWORD,
          acceptedTermsVersion: '2026-01',
        })
        .expect(400);

      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.errors.some((e: { path: string }) => e.path === 'mobileE164')).toBe(true);
    });

    it('rejects a tampered pagination cursor', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/users?cursor=dGFtcGVyZWQtY3Vyc29y')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
      expect(res.body.code).toBe('MALFORMED_CURSOR');
    });

    it('rejects a limit above the cap', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/users?limit=9999')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });
  });
});

describe('Session and token theft (e2e)', () => {
  let app: INestApplication;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await cleanupUsers(app, createdUserIds);
    await app.close();
  });

  it('treats refresh-token reuse as theft and revokes the whole chain', async () => {
    const user = await createUserWithRole(app, 'TEACHER');
    createdUserIds.push(user.userId);

    const { refreshCookie } = await login(app, user.phone);
    const original = cookieOf(refreshCookie);

    // A legitimate rotation.
    const rotated = await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', original)
      .expect(200);

    const replacement = refreshCookieFrom(rotated.headers);
    expect(replacement).not.toBe(original);

    // Replaying the consumed token is the theft signal.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', original)
      .expect(401);

    // The honest client's valid token must die too: on suspected theft
    // everyone is signed out, not only the attacker.
    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', replacement)
      .expect(401);
  });

  it('stops honouring a refresh token after logout', async () => {
    const user = await createUserWithRole(app, 'TEACHER');
    createdUserIds.push(user.userId);

    const { refreshCookie } = await login(app, user.phone);
    const cookie = cookieOf(refreshCookie);

    await request(app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie)
      .expect(204);

    await request(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', cookie)
      .expect(401);
  });
});
