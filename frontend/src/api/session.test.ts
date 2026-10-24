import { describe, expect, it, vi } from 'vitest';
import { fakeApi, json, problem } from '../test/fakeApi';
import { ApiError } from './errors';
import { endSession, getAccessToken, onSessionChange, refreshSession, startSession } from './session';

const tokens = (token: string) => () => json(200, { accessToken: token, expiresIn: 600 });

describe('refreshSession', () => {
  it('renews the access token from the cookie', async () => {
    fakeApi({ 'POST /api/v1/auth/refresh': tokens('fresh') });

    await expect(refreshSession()).resolves.toBe(true);
    expect(getAccessToken()).toBe('fresh');
  });

  it('sends ONE refresh however many callers ask at once', async () => {
    // The API treats a refresh token used twice as stolen, so five requests
    // failing together must share one renewal.
    const sent = fakeApi({ 'POST /api/v1/auth/refresh': tokens('fresh') });

    const results = await Promise.all([1, 2, 3, 4, 5].map(() => refreshSession()));

    expect(results).toEqual([true, true, true, true, true]);
    expect(sent).toHaveLength(1);
  });

  it('tries once more when another tab refreshed a moment ago', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': [
        () => problem(409, 'REFRESH_IN_PROGRESS', 'Another tab refreshed this session a moment ago.'),
        tokens('after-the-other-tab'),
      ],
    });

    await expect(refreshSession()).resolves.toBe(true);
    expect(sent).toHaveLength(2);
    expect(getAccessToken()).toBe('after-the-other-tab');
  });

  it('gives up after a second 409 rather than looping', async () => {
    const sent = fakeApi({
      'POST /api/v1/auth/refresh': () => problem(409, 'REFRESH_IN_PROGRESS', 'Try again.'),
    });

    await expect(refreshSession()).resolves.toBe(false);
    expect(sent).toHaveLength(2);
  });

  it('ends the session when the cookie is no longer good', async () => {
    startSession('old', 600);
    const changes: boolean[] = [];
    onSessionChange((signedIn) => changes.push(signedIn));
    fakeApi({ 'POST /api/v1/auth/refresh': () => problem(401, 'NOT_AUTHENTICATED', 'Please sign in.') });

    await expect(refreshSession()).resolves.toBe(false);
    expect(getAccessToken()).toBeNull();
    expect(changes).toEqual([false]);
  });

  it('reports an unreachable server as such, not as signed out', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));

    const outcome = await refreshSession().catch((e: unknown) => e);
    expect(outcome).toBeInstanceOf(ApiError);
    expect((outcome as ApiError).status).toBe(0);
  });
});

describe('the access token', () => {
  it('is renewed a minute before it expires', async () => {
    vi.useFakeTimers();
    const sent = fakeApi({ 'POST /api/v1/auth/refresh': tokens('renewed') });

    startSession('first', 600);
    await vi.advanceTimersByTimeAsync(539_000);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toHaveLength(1);
    expect(getAccessToken()).toBe('renewed');
  });

  it('is dropped on sign-out', () => {
    startSession('token', 600);
    endSession();
    expect(getAccessToken()).toBeNull();
  });
});
