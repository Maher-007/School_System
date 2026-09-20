/**
 * Phone formatting. No dependencies, deliberately.
 *
 * Extracted from AuthService so it can be tested without loading the auth
 * module graph, which reaches @nestjs/jwt and therefore an ESM package that a
 * CommonJS test runtime cannot require. A pure string function should never
 * need half the application booted to verify it.
 */

/** `+233244123456` becomes `+233 24•••••56`, safe to echo back to a caller. */
export function maskPhone(e164: string): string {
  if (e164.length < 6) return '•'.repeat(e164.length);
  const country = e164.slice(0, 4);
  const lead = e164.slice(4, 6);
  const tail = e164.slice(-2);
  return `${country} ${lead}${'•'.repeat(Math.max(0, e164.length - 8))}${tail}`;
}
