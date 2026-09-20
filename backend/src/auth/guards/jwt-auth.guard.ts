/**
 * Step 1 of the guard chain — 02-api-surface.md §4.2.1.
 *
 * Verifies the access token and that its session is still live. Every request
 * re-checks, in order: signature → expiry → `token_version` matches the user's
 * → session not revoked or expired. Bumping `users.token_version` therefore
 * invalidates every outstanding access token at once, which is what makes
 * "log out everywhere" and a password change take effect immediately.
 */

import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ProblemException } from '../../common/problem';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import type { AuthenticatedRequest } from '../auth-request';
import { PUBLIC_METADATA } from '../permissions.decorator';
import { TokenService } from '../token.service';

/** Redis key for a revoked session, so logout is effective before the token expires. */
export const revokedSessionKey = (sessionId: string): string => `sms:session:revoked:${sessionId}`;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.isPublic(context)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request.headers.authorization);

    if (!token) {
      throw new ProblemException('NOT_AUTHENTICATED', 'Please sign in to continue.');
    }

    const claims = await this.tokens.verifyAccessToken(token);
    if (!claims) {
      // Deliberately one generic answer for malformed, expired and bad-signature
      // tokens: distinguishing them tells an attacker which they achieved.
      throw new ProblemException('TOKEN_EXPIRED', 'Your session has expired. Please sign in again.');
    }

    // Redis first — it is the cheap check, and the common case for a revoked
    // session is a user who just logged out on another device.
    if (await this.redis.client.exists(revokedSessionKey(claims.sessionId))) {
      throw new ProblemException('SESSION_REVOKED', 'You have been signed out. Please sign in again.');
    }

    const session = await this.prisma.authSession.findUnique({
      where: { id: claims.sessionId },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
        mfaVerifiedAt: true,
        stepUpVerifiedAt: true,
        activeRoleAssignmentId: true,
        user: {
          select: { id: true, tokenVersion: true, status: true, deletedAt: true, mfaEnabled: true },
        },
      },
    });

    if (!session || session.revokedAt !== null || session.expiresAt <= new Date()) {
      throw new ProblemException('SESSION_REVOKED', 'You have been signed out. Please sign in again.');
    }

    const { user } = session;

    if (user.deletedAt !== null || user.status !== 'ACTIVE') {
      throw new ProblemException(
        'SESSION_REVOKED',
        'This account is no longer active. Please contact an administrator.',
      );
    }

    if (user.tokenVersion !== claims.tokenVersion) {
      throw new ProblemException(
        'SESSION_REVOKED',
        'Your sign-in details changed, so you have been signed out. Please sign in again.',
      );
    }

    request.auth = {
      userId: user.id,
      sessionId: session.id,
      baseRole: claims.baseRole,
      mfaVerifiedAt: session.mfaVerifiedAt,
      sessionActiveRoleAssignmentId: session.activeRoleAssignmentId,
      stepUpVerifiedAt: session.stepUpVerifiedAt,
    };

    // Touch last-seen without blocking the response.
    void this.prisma.authSession
      .update({ where: { id: session.id }, data: { lastSeenAt: new Date() } })
      .catch(() => undefined);

    return true;
  }

  private isPublic(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean>(PUBLIC_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]) === true
    );
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (!value || scheme?.toLowerCase() !== 'bearer') return null;
  return value.trim() || null;
}
