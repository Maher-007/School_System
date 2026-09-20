/**
 * Session and refresh-token lifecycle — 02-api-surface.md §4.1.1.
 *
 * The security-critical part of this file is `rotateRefreshToken`. Refresh
 * tokens rotate on every use, and presenting one that has already been used is
 * treated as THEFT, not as a retry: the entire session chain is revoked.
 *
 * The reasoning: a legitimate client never replays a rotated token, because it
 * received a replacement. A replay therefore means either the token leaked, or
 * an attacker used it first and the real user is now presenting the stale one.
 * In both cases the safe response is to end the session and make everyone sign
 * in again, and the cost of a false positive is one extra login.
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BaseRole, SessionRevokeReason } from '@prisma/client';
import { ProblemException } from '../common/problem';
import type { Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { revokedSessionKey } from './guards/jwt-auth.guard';
import { TokenService } from './token.service';
import { parseDuration } from '../common/time/duration';

export interface SessionContext {
  ip: string;
  userAgent: string;
  deviceLabel?: string | undefined;
}

export interface IssuedSession {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  refreshExpiresAt: Date;
}

@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  /** How long an access token lives — drives the deny-list TTL in `revoke`. */
  private readonly accessTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly tokens: TokenService,
    config: ConfigService<Env, true>,
  ) {
    this.accessTtlMs = parseDuration(String(config.get('JWT_ACCESS_TTL', { infer: true })));
  }

  /** Creates a session and its first refresh token. */
  async create(
    user: { id: string; tokenVersion: number },
    baseRole: BaseRole,
    context: SessionContext,
    options: { mfaVerified: boolean; activeRoleAssignmentId?: string | null } = {
      mfaVerified: false,
    },
  ): Promise<IssuedSession> {
    const refresh = this.tokens.issueRefreshToken();
    const now = new Date();

    const session = await this.prisma.authSession.create({
      data: {
        userId: user.id,
        lastSeenAt: now,
        // The session's own lifetime matches the refresh window: once the
        // refresh token can no longer be exchanged, the session is dead anyway.
        expiresAt: refresh.expiresAt,
        ip: context.ip,
        userAgent: context.userAgent,
        deviceLabel: context.deviceLabel ?? null,
        mfaVerifiedAt: options.mfaVerified ? now : null,
        activeRoleAssignmentId: options.activeRoleAssignmentId ?? null,
        refreshTokens: {
          create: { tokenHash: refresh.tokenHash, expiresAt: refresh.expiresAt },
        },
      },
      select: { id: true },
    });

    const accessToken = await this.tokens.signAccessToken({
      sub: user.id,
      sessionId: session.id,
      tokenVersion: user.tokenVersion,
      baseRole,
      activeRoleAssignmentId: options.activeRoleAssignmentId ?? null,
    });

    return {
      accessToken,
      refreshToken: refresh.token,
      sessionId: session.id,
      refreshExpiresAt: refresh.expiresAt,
    };
  }

  /**
   * Exchanges a refresh token for a new pair.
   *
   * Every failure path returns the same generic problem, so an attacker
   * probing with stolen or guessed tokens learns nothing about which of
   * "unknown", "expired", "revoked" or "already used" applied.
   */
  async rotateRefreshToken(presented: string, context: SessionContext): Promise<IssuedSession> {
    const tokenHash = this.tokens.hashRefreshToken(presented);

    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        sessionId: true,
        usedAt: true,
        revokedAt: true,
        expiresAt: true,
        session: {
          select: {
            id: true,
            userId: true,
            revokedAt: true,
            expiresAt: true,
            mfaVerifiedAt: true,
            activeRoleAssignmentId: true,
            user: {
              select: { id: true, tokenVersion: true, status: true, deletedAt: true },
            },
          },
        },
      },
    });

    if (!existing) throw this.rejected();

    // ── Reuse detection ──────────────────────────────────────────────────────
    if (existing.usedAt !== null) {
      this.logger.warn(
        { sessionId: existing.sessionId },
        'Refresh token reuse detected — revoking the entire session chain',
      );
      await this.revoke(existing.sessionId, 'REFRESH_REUSE_DETECTED');
      // A `security_alerts` row (rule REFRESH_TOKEN_REUSE) is raised here once
      // schema §23 lands. The revocation above is the part that matters now.
      throw this.rejected();
    }

    const { session } = existing;
    const now = new Date();

    if (
      existing.revokedAt !== null ||
      existing.expiresAt <= now ||
      session.revokedAt !== null ||
      session.expiresAt <= now ||
      session.user.deletedAt !== null ||
      session.user.status !== 'ACTIVE'
    ) {
      throw this.rejected();
    }

    const replacement = this.tokens.issueRefreshToken();

    // Marking the old token used and creating its replacement must be atomic:
    // a crash between them would either strand the client without a token or
    // leave a live token that reuse detection would later fire on.
    await this.prisma.$transaction(async (tx) => {
      const created = await tx.refreshToken.create({
        data: {
          sessionId: session.id,
          tokenHash: replacement.tokenHash,
          expiresAt: replacement.expiresAt,
        },
        select: { id: true },
      });

      await tx.refreshToken.update({
        where: { id: existing.id },
        data: { usedAt: now, replacedById: created.id },
      });

      await tx.authSession.update({
        where: { id: session.id },
        data: { lastSeenAt: now, ip: context.ip, userAgent: context.userAgent },
      });
    });

    const baseRole = await this.resolveBaseRole(session.user.id, session.activeRoleAssignmentId);

    const accessToken = await this.tokens.signAccessToken({
      sub: session.user.id,
      sessionId: session.id,
      tokenVersion: session.user.tokenVersion,
      baseRole,
      activeRoleAssignmentId: session.activeRoleAssignmentId,
    });

    return {
      accessToken,
      refreshToken: replacement.token,
      sessionId: session.id,
      refreshExpiresAt: replacement.expiresAt,
    };
  }

  /**
   * Revokes one session and denies its access tokens immediately.
   *
   * The Redis entry is what closes the gap between revocation and the access
   * token's own expiry — without it, a logged-out token would keep working for
   * up to ten minutes.
   */
  async revoke(sessionId: string, reason: SessionRevokeReason): Promise<void> {
    const now = new Date();

    await this.prisma.$transaction([
      this.prisma.authSession.updateMany({
        where: { id: sessionId, revokedAt: null },
        data: { revokedAt: now, revokeReason: reason },
      }),
      this.prisma.refreshToken.updateMany({
        where: { sessionId, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);

    // Expire the deny-list entry when the longest-lived access token would
    // have died anyway, so the key set cannot grow without bound. This MUST
    // derive from the configured access-token TTL: a hardcoded value that is
    // shorter than the real TTL would let a revoked token start working again
    // once the key expired.
    const ttlSeconds = Math.ceil(this.accessTtlMs / 1000) + 60;
    await this.redis.client.set(revokedSessionKey(sessionId), reason, 'EX', ttlSeconds);
  }

  /** Revokes every session a user holds — "log out everywhere". */
  async revokeAllForUser(userId: string, reason: SessionRevokeReason): Promise<number> {
    const sessions = await this.prisma.authSession.findMany({
      where: { userId, revokedAt: null },
      select: { id: true },
    });

    for (const session of sessions) {
      await this.revoke(session.id, reason);
    }

    // Bumping tokenVersion invalidates outstanding access tokens even for
    // sessions created between the query above and now.
    await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });

    return sessions.length;
  }

  /**
   * Revokes the session that owns a refresh token.
   *
   * Sign-out works from the refresh cookie rather than the access token,
   * because signing out has to work when the access token has already expired
   * — which is exactly the moment someone reaches for it.
   */
  async revokeByRefreshToken(presented: string, reason: SessionRevokeReason): Promise<void> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefreshToken(presented) },
      select: { sessionId: true },
    });

    // An unknown or already-rotated token means there is nothing to revoke.
    // The caller clears the cookie regardless, so the client ends up signed
    // out either way — and saying nothing here avoids confirming whether the
    // token was real.
    if (!row) return;

    await this.revoke(row.sessionId, reason);
  }

  /** Revokes every session belonging to the owner of a refresh token. */
  async revokeAllByRefreshToken(
    presented: string,
    reason: SessionRevokeReason,
  ): Promise<number> {
    const row = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefreshToken(presented) },
      select: { session: { select: { userId: true } } },
    });

    if (!row) throw this.rejected();

    return this.revokeAllForUser(row.session.userId, reason);
  }

  /**
   * The base role carried in a refreshed access token must reflect who the
   * user actually is.
   *
   * ActiveRoleGuard re-resolves authorization from the database on every
   * request, so this claim is not what grants access. But a signed token is
   * precisely the kind of artefact that later gets trusted by mistake, so it
   * must not carry a statement we already know to be false.
   */
  private async resolveBaseRole(
    userId: string,
    activeAssignmentId: string | null,
  ): Promise<BaseRole> {
    const assignments = await this.prisma.userRoleAssignment.findMany({
      where: {
        userId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true, role: { select: { baseRole: true, isActive: true } } },
    });

    const usable = assignments.filter((a) => a.role.isActive);
    const active = usable.find((a) => a.id === activeAssignmentId) ?? usable[0];

    // Someone with no usable assignment cannot get past ActiveRoleGuard in any
    // case, so the least-privileged value is the safe placeholder.
    return active?.role.baseRole ?? 'STUDENT';
  }

  private rejected(): ProblemException {
    return new ProblemException(
      'SESSION_REVOKED',
      'Your session has ended. Please sign in again.',
    );
  }
}
