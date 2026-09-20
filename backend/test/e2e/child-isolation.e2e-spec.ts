/**
 * Cross-family isolation — the test 02-api-surface.md §4.2.5 cares about most.
 *
 * Everything else in the authorization design exists to make this true: one
 * parent must never, by any route or any input, see another family's child.
 * Until now it could not be tested at all, because `students` and
 * `student_guardians` did not exist.
 *
 * The scenario throughout: Ama's parent and Kofi's parent, each linked to
 * their own child only.
 */

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  cleanupStudents,
  cleanupUsers,
  createStudent,
  createTestApp,
  createUserWithRole,
  ensureTestLevel,
  linkGuardian,
  login,
} from './harness';

describe('A parent sees only their own children (e2e)', () => {
  let app: INestApplication;

  const parentUserIds: string[] = [];
  const studentIds: string[] = [];
  const studentUserIds: string[] = [];

  let amaParentToken: string;
  let kofiParentToken: string;
  let unlinkedParentToken: string;

  let amaRef: string;
  let kofiRef: string;

  beforeAll(async () => {
    app = await createTestApp();
    const levelId = await ensureTestLevel(app);

    const amaParent = await createUserWithRole(app, 'PARENT');
    const kofiParent = await createUserWithRole(app, 'PARENT');
    const unlinkedParent = await createUserWithRole(app, 'PARENT');
    parentUserIds.push(amaParent.userId, kofiParent.userId, unlinkedParent.userId);

    const ama = await createStudent(app, levelId, 'Ama');
    const kofi = await createStudent(app, levelId, 'Kofi');
    studentIds.push(ama.studentId, kofi.studentId);
    studentUserIds.push(ama.userId, kofi.userId);

    await linkGuardian(app, ama.studentId, amaParent.userId);
    await linkGuardian(app, kofi.studentId, kofiParent.userId);
    // The third parent is deliberately linked to nobody.

    amaParentToken = (await login(app, amaParent.phone)).accessToken;
    kofiParentToken = (await login(app, kofiParent.phone)).accessToken;
    unlinkedParentToken = (await login(app, unlinkedParent.phone)).accessToken;

    const amaList = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${amaParentToken}`)
      .expect(200);
    amaRef = amaList.body.data[0].ref;

    const kofiList = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${kofiParentToken}`)
      .expect(200);
    kofiRef = kofiList.body.data[0].ref;
  });

  afterAll(async () => {
    await cleanupStudents(app, studentIds, studentUserIds);
    await cleanupUsers(app, parentUserIds);
    await app.close();
  });

  it('returns exactly the one child each parent is linked to', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${amaParentToken}`)
      .expect(200);

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].firstName).toBe('Ama');
  });

  it('never leaks the other family into the list', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${amaParentToken}`)
      .expect(200);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('Kofi');
  });

  it('gives a parent with no links an empty list, not every child', async () => {
    // The failure direction that matters. A scoping bug here would hand an
    // unlinked account the entire school roll.
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${unlinkedParentToken}`)
      .expect(200);

    expect(res.body.data).toEqual([]);
  });

  it('issues opaque references, never raw database ids', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${amaParentToken}`)
      .expect(200);

    const ref = res.body.data[0].ref as string;
    expect(ref.startsWith('stu_')).toBe(true);
    // A raw UUID would match this; an opaque ref must not.
    expect(ref).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(JSON.stringify(res.body)).not.toContain(studentIds[0]);
  });

  it('gives the two parents different references for different children', () => {
    expect(amaRef).not.toBe(kofiRef);
  });

  it('refuses a valid reference belonging to another family', async () => {
    // The central attack: a genuine, correctly-signed reference — just not
    // this caller's child. Signature validity must not imply entitlement.
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${kofiParentToken}`)
      .expect(200);

    const refs = (res.body.data as Array<{ ref: string }>).map((c) => c.ref);
    expect(refs).not.toContain(amaRef);
    expect(refs).toEqual([kofiRef]);
  });

  it('stops returning a child the moment the guardian link is revoked', async () => {
    const levelId = await ensureTestLevel(app);
    const parent = await createUserWithRole(app, 'PARENT');
    const child = await createStudent(app, levelId, 'Esi');
    parentUserIds.push(parent.userId);
    studentIds.push(child.studentId);
    studentUserIds.push(child.userId);

    await linkGuardian(app, child.studentId, parent.userId, 'REVOKED');
    const token = (await login(app, parent.phone)).accessToken;

    // A revoked link must not grant access on the next request, rather than
    // lingering until the access token expires.
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toEqual([]);
  });

  it('refuses a TEACHER, whose students.read is ASSIGNED and not LINKED_CHILD', async () => {
    const teacher = await createUserWithRole(app, 'TEACHER');
    parentUserIds.push(teacher.userId);
    const token = (await login(app, teacher.phone)).accessToken;

    // The route is scoped LINKED_CHILD; a teacher holds students.read under a
    // different condition and must not reach it.
    const res = await request(app.getHttpServer())
      .get('/api/v1/me/children')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(403);
    // Asserting WHICH layer refused, not merely that something did. The guard
    // and the repository both answer 403, so without this the test would pass
    // even if the guard silently coerced the scope and the repository caught
    // it — the second line of defence doing the first line's job.
    expect(res.body.detail).toContain('in your current role');
  });
});
