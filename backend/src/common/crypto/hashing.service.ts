/**
 * All password, token and code hashing.
 *
 * Centralised deliberately: the rules from brief §17B are easy to get subtly
 * wrong in ten different places, and a mistake here is silent. Nothing else in
 * the codebase may call argon2, createHmac or compare a secret with `===`.
 *
 * Three distinct treatments, because the threat differs:
 *
 *   PASSWORDS      argon2id — deliberately slow, salted per password, because
 *                  they are low-entropy and attacker-guessable.
 *   SHORT CODES    HMAC-SHA256 with a server-side pepper — a 6-digit OTP has
 *                  only a million possibilities, so a stolen database of bare
 *                  hashes would be trivially reversible by brute force. The
 *                  pepper lives in the environment, not the database, so a
 *                  dump alone is not enough.
 *   LONG TOKENS    plain SHA-256 — refresh tokens, invitation and link tokens
 *                  carry 256 bits of entropy, so stretching buys nothing.
 */

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { createHmac, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Env } from '../../config/env';

/**
 * OWASP Password Storage Cheat Sheet, argon2id: m=19456 KiB, t=2, p=1.
 * Tuned for roughly 50ms on server hardware — slow enough to matter to an
 * attacker, fast enough that a parent signing in on a phone does not notice.
 */
const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

@Injectable()
export class HashingService {
  private readonly pepper: Buffer;

  constructor(config: ConfigService<Env, true>) {
    // ConfigService's inferred return type does not resolve cleanly against
    // Buffer.from's overloads, so coerce explicitly. The value is already a
    // validated non-empty string by this point (config/env.ts).
    const pepper = String(config.get('CODE_HASH_PEPPER', { infer: true }));
    this.pepper = Buffer.from(pepper, 'utf8');
  }

  // ── Passwords ──────────────────────────────────────────────────────────────

  /** Returns a self-describing argon2id string (algorithm, params and salt included). */
  async hashPassword(plaintext: string): Promise<string> {
    return argon2Hash(plaintext, ARGON2_OPTIONS);
  }

  /**
   * Never throws on a malformed stored hash — it returns false, so a corrupted
   * row fails the login rather than 500-ing and revealing that the account exists.
   */
  async verifyPassword(storedHash: string, plaintext: string): Promise<boolean> {
    try {
      return await argon2Verify(storedHash, plaintext, ARGON2_OPTIONS);
    } catch {
      return false;
    }
  }

  // ── Short codes: OTPs, link codes, recovery codes ──────────────────────────

  /**
   * HMAC-SHA256 with the server-side pepper.
   *
   * Returns `Uint8Array<ArrayBuffer>` rather than `Buffer` on purpose, and the
   * same applies to every hash below. Node types `Buffer` as
   * `Buffer<ArrayBufferLike>`, which admits `SharedArrayBuffer`, while Prisma
   * types `Bytes` columns as `Uint8Array<ArrayBuffer>`. Since every hash here
   * ends up in a Bytes column, converting at the source means a call site
   * cannot forget to.
   */
  hashCode(code: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      createHmac('sha256', this.pepper).update(this.normaliseCode(code)).digest(),
    );
  }

  /**
   * Compares in constant time. A length-dependent early return would leak the
   * code's shape to a timing attacker.
   */
  verifyCode(storedHash: Uint8Array, submitted: string): boolean {
    return this.equals(storedHash, this.hashCode(submitted));
  }

  /**
   * HMAC of a normalised phone number or email, so per-destination rate limits
   * and cooldowns work without storing the destination in plain text
   * (`verification_codes.destination_hash`).
   */
  hashDestination(destination: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      createHmac('sha256', this.pepper).update(destination.trim().toLowerCase()).digest(),
    );
  }

  /** HMAC of a submitted login identifier, for `login_attempts`. */
  hashIdentifier(identifier: string): Uint8Array<ArrayBuffer> {
    return this.hashDestination(identifier);
  }

  // ── Long, high-entropy tokens ──────────────────────────────────────────────

  /** SHA-256. Used for refresh, invitation, trusted-device and calendar-feed tokens. */
  hashToken(token: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(createHash('sha256').update(token, 'utf8').digest());
  }

  verifyToken(storedHash: Uint8Array, submitted: string): boolean {
    return this.equals(storedHash, this.hashToken(submitted));
  }

  // ── Generation ─────────────────────────────────────────────────────────────

  /** URL-safe random token. 32 bytes = 256 bits. */
  randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  /**
   * A numeric OTP, using rejection-free `randomInt` rather than `% 10`, which
   * would bias the leading digit.
   */
  randomNumericCode(digits = 6): string {
    const max = 10 ** digits;
    return randomInt(0, max).toString().padStart(digits, '0');
  }

  /**
   * Base32 link code (Crockford-style alphabet, no I/L/O/U) for guardian links
   * and student activation. ~50 bits at 10 characters, and readable aloud over
   * the phone without confusing 0 with O.
   */
  randomLinkCode(length = 10): string {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    let out = '';
    for (let i = 0; i < length; i++) {
      out += alphabet[randomInt(0, alphabet.length)];
    }
    return out;
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** Uppercased, with spaces and dashes removed, so "abcd-ef" matches "ABCDEF". */
  private normaliseCode(code: string): string {
    return code.replace(/[\s-]/g, '').toUpperCase();
  }

  private equals(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
  }
}
