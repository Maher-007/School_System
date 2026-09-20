/**
 * @sms/shared — the contract between the API and the web client.
 *
 * Everything here is imported by both sides, so the two cannot drift
 * (02-api-surface.md §3.7). Nothing in this package may import from the
 * backend, from Prisma, or from any Node-only API: it has to run in a browser.
 */

export * from './errors';
export * from './pagination';
