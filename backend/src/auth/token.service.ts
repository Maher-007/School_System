/**
 * Access tokens, refresh tokens and opaque public references.
 *
 * Token design is 02-api-surface.md §4.1.1:
 *
 *   ACCESS   ~10 minutes, a JWT carrying sessionId and tokenVersion. Short
 *            enough that revocation latency is tolerable, and every request
 *            re-checks the session against Redis anyway.
 *   REFRESH  30 days, rotating, opaque. Only its SHA-256 is stored. Presenting
 *            one twice is treated as theft, not as a retry (§4.1.1).
 */

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { BaseRole } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { HashingService } from '../common/crypto/hashing.service';
import type { Env } from '../config/env';

/** Claims carried by an access token. Kept small — it travels on every request. */
export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  sessionId: string;
  /** Must match `users.token_version`, or every outstanding token is void. */
  tokenVersion: number;
  baseRole: BaseRole;
  activeRoleAssignmentId: string | null;
}

export interface IssuedRefreshToken {
  /** Sent to the client as an HttpOnly cookie. Never stored anywhere. */
  token: string;
  /** SHA-256 of the token — this is what goes in the database (a Prisma Bytes column). */
  tokenHash: Uint8Array<ArrayBuffer>;
  expiresAt: Date;
}

/**
 * Entity prefixes for opaque references (decision E1).
 *
 * Internal UUIDs are never exposed to parents, students or the chatbot. A ref
 * is the entity's id plus a truncated HMAC tag, so it cannot be forged and
 * cannot be enumerated by incrementing.
 */
export const REF_PREFIX = {
  student: 'stu',
  invoice: 'inv',
  report: 'rpt',
  transcript: 'trn',
  payment: 'pay',
  appointment: 'apt',
  conversation: 'cnv',
  feedback: 'fbk',
} as const;

export type RefKind = keyof typeof REF_PREFIX;

const REF_TAG_BYTES = 8;

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);
  private readonly refSecret: Buffer;
  private readonly refreshTtlMs: number;

  constructor(
    private readonly jwt: JwtService,
    private readonly hashing: HashingService,
    private readonly config: ConfigService<Env, true>,
  ) {
    // Coerced for the same reason as the pepper in HashingService: the inferred
    // config type does not resolve against Buffer.from's overloads.
    const refSecret = String(config.get('OPAQUE_REF_SECRET', { infer: true }));
    this.refSecret = Buffer.from(refSecret, 'utf8');
    this.refreshTtlMs = parseDuration(config.get('JWT_REFRESH_TTL', { infer: true }));
  }

  // ── Access tokens ──────────────────────────────────────────────────────────

  async signAccessToken(claims: AccessTokenClaims): Promise<string> {
    return this.jwt.signAsync(claims, {
      secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      expiresIn: this.config.get('JWT_ACCESS_TTL', { infer: true }),
    });
  }

  /**
   * Returns null rather than throwing on any invalid token. The caller turns
   * that into a single generic 401: distinguishing "malformed" from "expired"
   * from "wrong signature" tells an attacker which of those they achieved.
   */
  async verifyAccessToken(token: string): Promise<AccessTokenClaims | null> {
    try {
      return await this.jwt.verifyAsync<AccessTokenClaims>(token, {
        secret: this.config.get('JWT_ACCESS_SECRET', { infer: true }),
      });
    } catch {
      return null;
    }
  }

  // ── Refresh tokens ─────────────────────────────────────────────────────────

  issueRefreshToken(): IssuedRefreshToken {
    const token = this.hashing.randomToken(32);
    return {
      token,
      tokenHash: this.hashing.hashToken(token),
      expiresAt: new Date(Date.now() + this.refreshTtlMs),
    };
  }

  hashRefreshToken(token: string): Uint8Array<ArrayBuffer> {
    return this.hashing.hashToken(token);
  }

  // ── Opaque public references (E1) ──────────────────────────────────────────

  /**
   * `stu_3f9a…` — a signed, non-enumerable handle for a UUID.
   *
   * Resolution re-checks the HMAC, so a tampered ref is rejected before it ever
   * reaches a query. It still does not grant access: the caller's AccessScope
   * is applied exactly as it would be for a raw id.
   */
  encodeRef(kind: RefKind, uuid: string): string {
    const raw = Buffer.from(uuid.replace(/-/g, ''), 'hex');
    if (raw.length !== 16) {
      throw new Error(`Cannot encode reference: ${uuid} is not a UUID`);
    }
    const tag = this.refTag(kind, raw);
    return `${REF_PREFIX[kind]}_${Buffer.concat([raw, tag]).toString('base64url')}`;
  }

  /** Returns null for anything malformed, mis-prefixed or tampered with. */
  decodeRef(kind: RefKind, ref: string): string | null {
    const expectedPrefix = `${REF_PREFIX[kind]}_`;
    if (!ref.startsWith(expectedPrefix)) return null;

    let decoded: Buffer;
    try {
      decoded = Buffer.from(ref.slice(expectedPrefix.length), 'base64url');
    } catch {
      return null;
    }

    if (decoded.length !== 16 + REF_TAG_BYTES) return null;

    const raw = decoded.subarray(0, 16);
    const tag = decoded.subarray(16);
    const expected = this.refTag(kind, raw);

    if (tag.length !== expected.length || !timingSafeEqual(tag, expected)) {
      this.logger.warn({ kind }, 'Rejected an opaque reference with an invalid signature');
      return null;
    }

    const hex = raw.toString('hex');
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join('-');
  }

  /** The kind is bound into the tag, so a student ref cannot be replayed as an invoice ref. */
  private refTag(kind: RefKind, raw: Buffer): Buffer {
    return createHmac('sha256', this.refSecret)
      .update(kind)
      .update(raw)
      .digest()
      .subarray(0, REF_TAG_BYTES);
  }
}

/** Parses `10m`, `30d`, `12h`, `45s` into milliseconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid duration "${value}". Use a form like 10m, 12h or 30d.`);
  }
  const amount = Number(match[1]);
  const unit = match[2] as 's' | 'm' | 'h' | 'd';
  const multiplier = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
  return amount * multiplier;
}
