/**
 * The signed-in session: an access token in memory, renewed from a cookie.
 *
 * THE ACCESS TOKEN NEVER TOUCHES STORAGE. It lives in this module's memory
 * only, so script injected into the page cannot lift it from localStorage,
 * and it is gone when the tab closes. The long-lived credential is the
 * refresh cookie, which is HttpOnly: the page cannot read it at all, and the
 * browser sends it only to /api/v1/auth.
 *
 * Renewal is done ONE AT A TIME. Several requests failing together with an
 * expired token share a single refresh, because the API treats a refresh
 * token used twice as stolen. Two TABS refreshing at the same moment are the
 * one case it forgives, answering 409 REFRESH_IN_PROGRESS to the second;
 * that tab simply tries once more, by which time the browser holds the new
 * cookie.
 */

import { API_BASE } from '../config';
import { portal } from '../portal';
import { ApiError } from './errors';

type Listener = (signedIn: boolean) => void;

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
}

let accessToken: string | null = null;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let inflight: Promise<boolean> | null = null;
const listeners = new Set<Listener>();

/** Signing out in one tab signs out the others. */
const channel =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('sms-session');
channel?.addEventListener('message', (event) => {
  if (event.data === 'signed-out') endSession({ broadcast: false });
});

export function getAccessToken(): string | null {
  return accessToken;
}

export function onSessionChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function startSession(token: string, expiresInSeconds: number): void {
  accessToken = token;
  clearTimeout(renewTimer);
  // Renew a minute before expiry, so a request rarely meets an expired token.
  const delay = Math.max(expiresInSeconds - 60, 10) * 1000;
  renewTimer = setTimeout(() => {
    void refreshSession().catch(() => undefined);
  }, delay);
}

export function endSession({ broadcast = true }: { broadcast?: boolean } = {}): void {
  const wasSignedIn = accessToken !== null;
  accessToken = null;
  clearTimeout(renewTimer);
  if (broadcast) channel?.postMessage('signed-out');
  if (wasSignedIn || !broadcast) listeners.forEach((listener) => listener(false));
}

/**
 * Renews the access token from the refresh cookie.
 *
 * Resolves true when renewed and false when there is no session to renew.
 * Rejects with a network ApiError when the server cannot be reached, so the
 * caller can tell "signed out" from "offline".
 */
export function refreshSession(): Promise<boolean> {
  inflight ??= attempt(true).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function attempt(mayRetry: boolean): Promise<boolean> {
  let response: Response;
  try {
    // Each app renews its own session, from its own cookie.
    response = await fetch(`${API_BASE}/auth/refresh?portal=${portal()}`, { method: 'POST', credentials: 'include' });
  } catch {
    throw ApiError.network();
  }

  if (response.ok) {
    const body = (await response.json()) as TokenResponse;
    startSession(body.accessToken, body.expiresIn);
    return true;
  }

  if (response.status === 409 && mayRetry) {
    // Another tab rotated the cookie a moment ago; the browser now holds the
    // new one, so the second attempt succeeds.
    await new Promise((resolve) => setTimeout(resolve, 250));
    return attempt(false);
  }

  if (accessToken !== null) endSession({ broadcast: false });
  return false;
}

/** For tests: forget everything between cases. */
export function resetSessionForTests(): void {
  accessToken = null;
  inflight = null;
  clearTimeout(renewTimer);
  listeners.clear();
}
