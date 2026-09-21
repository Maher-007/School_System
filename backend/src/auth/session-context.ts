/**
 * The request facts recorded against a session, a login attempt or a step-up.
 *
 * Extracted so every caller derives them the same way. The IP in particular
 * has a rule attached to it, and a second copy of this function somewhere else
 * is how that rule gets quietly dropped.
 */

import type { Request } from 'express';
import type { SessionContext } from './session.service';

export function contextFrom(request: Request): SessionContext {
  return {
    // Trusted only as far as Express's configured proxy hops; never a raw
    // X-Forwarded-For (schema §9).
    ip: request.ip ?? '0.0.0.0',
    userAgent: request.get('user-agent') ?? 'unknown',
  };
}
