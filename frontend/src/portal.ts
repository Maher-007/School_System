/**
 * Which app this is: the school's website (teachers, parents and pupils) or
 * the admin dashboard (administrators).
 *
 * One codebase builds both, from two entry points, and each says which it is
 * before anything renders. Signing in, renewing and signing out tell the API,
 * which refuses an account at the app it does not belong to (before any code
 * is asked for) and keeps each app's session in its own cookie, so the two
 * can be open side by side.
 */

import { ADMIN_URL, SCHOOL_URL } from './config';

export type Portal = 'SCHOOL' | 'ADMIN';

let current: Portal = 'SCHOOL';

/** Called once by each entry point, and by tests rendering the dashboard. */
export function setPortal(portal: Portal): void {
  current = portal;
}

export function portal(): Portal {
  return current;
}

/** Where an account with this role signs in. */
export function portalOf(baseRole: string): Portal {
  return baseRole === 'SUPERADMIN' || baseRole === 'ADMIN' ? 'ADMIN' : 'SCHOOL';
}

export const PORTAL_NAME: Record<Portal, string> = {
  SCHOOL: 'the school’s website',
  ADMIN: 'the admin dashboard',
};

export function portalUrl(portal: Portal): string {
  return portal === 'ADMIN' ? ADMIN_URL : SCHOOL_URL;
}
