/**
 * Where the API lives.
 *
 * Empty by default: the app calls `/api/v1/...` on its own origin, which the
 * Vite dev server forwards to the API. In production the same holds behind one
 * domain. Set VITE_API_ORIGIN only if the API is served from somewhere else,
 * and then add that origin's frontend to the API's CORS_ORIGINS.
 */
export const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN ?? '').replace(/\/$/, '');

export const API_BASE = `${API_ORIGIN}/api/v1`;

export const APP_NAME = 'School Management System';

/**
 * Where each app lives, for sending someone who came to the wrong one on to
 * the right one. In production, two addresses (say www. and admin.).
 */
export const SCHOOL_URL = (import.meta.env.VITE_SCHOOL_URL ?? 'http://localhost:5190').replace(/\/$/, '');
export const ADMIN_URL = (import.meta.env.VITE_ADMIN_URL ?? 'http://localhost:5191').replace(/\/$/, '');
