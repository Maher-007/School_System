import { describe, expect, it } from 'vitest';
import { fakeApi, json, problem } from '../test/fakeApi';
import { api, call } from './client';
import { ApiError } from './errors';
import { getAccessToken, startSession } from './session';

const ME = { id: 'u1', firstName: 'Ama', lastName: 'Mensah', greeting: 'Good morning, Ama' };

describe('call', () => {
  it('sends the access token and returns the data', async () => {
    startSession('token-1', 600);
    const sent = fakeApi({ 'GET /api/v1/me': () => json(200, ME) });

    const me = await call(() => api.GET('/api/v1/me'));

    expect(me.firstName).toBe('Ama');
    expect(sent[0]?.authorization).toBe('Bearer token-1');
  });

  it('renews an expired token once and repeats the request with the new one', async () => {
    startSession('expired', 600);
    const sent = fakeApi({
      'GET /api/v1/me': [() => problem(401, 'NOT_AUTHENTICATED', 'Please sign in.'), () => json(200, ME)],
      'POST /api/v1/auth/refresh': () => json(200, { accessToken: 'renewed', expiresIn: 600 }),
    });

    const me = await call(() => api.GET('/api/v1/me'));

    expect(me.firstName).toBe('Ama');
    expect(sent.map((s) => `${s.method} ${s.path} ${s.authorization ?? ''}`)).toEqual([
      'GET /api/v1/me Bearer expired',
      'POST /api/v1/auth/refresh ',
      'GET /api/v1/me Bearer renewed',
    ]);
  });

  it('repeats a request WITH its body after renewing', async () => {
    // The request is rebuilt, not resent: a body already read cannot be sent twice.
    startSession('expired', 600);
    const sent = fakeApi({
      'POST /api/v1/class-sessions': [
        () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in.'),
        () => json(201, { id: 'lesson-1' }),
      ],
      'POST /api/v1/auth/refresh': () => json(200, { accessToken: 'renewed', expiresIn: 600 }),
    });
    const body = { courseOfferingId: 'o1', sessionDate: '2026-09-15', startTime: '08:00', endTime: '08:40' };

    await call(() => api.POST('/api/v1/class-sessions', { body }));

    expect(sent[2]?.body).toEqual(body);
  });

  it('gives up when renewal fails, and the session ends', async () => {
    startSession('expired', 600);
    fakeApi({
      'GET /api/v1/me': () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in.'),
      'POST /api/v1/auth/refresh': () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in.'),
    });

    await expect(call(() => api.GET('/api/v1/me'))).rejects.toMatchObject({ status: 401 });
    expect(getAccessToken()).toBeNull();
  });

  it('does not try to renew when nobody was signed in', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/login': () => problem(401, 'BAD_CREDENTIALS', 'That phone number or password is not correct.'),
    });

    const error = await call(() =>
      api.POST('/api/v1/auth/login', { body: { identifier: 'x', password: 'y' } }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('BAD_CREDENTIALS');
    expect((error as ApiError).message).toBe('That phone number or password is not correct.');
    expect(sent).toHaveLength(1);
  });

  it('turns a dropped connection into a network ApiError', async () => {
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));

    await expect(call(() => api.GET('/api/v1/me'))).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
  });
});
