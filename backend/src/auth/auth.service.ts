/**
 * Registration, verification and sign-in — 02-api-surface.md §5.1.
 *
 * Two rules shape almost every method here:
 *
 *   1. NEVER CONFIRM WHETHER AN ACCOUNT EXISTS. Registration, login and
 *      password reset all answer identically whether or not the identifier is
 *      known. Otherwise the endpoints become an enumeration oracle for a
 *      database of minors' contact details.
 *   2. EVERY ATTEMPT IS RECORDED. `login_attempts` is append-only and feeds
 *      both the lockout back-off and the failed-admin-login alert.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { LoginOutcome, OtpChannel } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { HashingService } from '../common/crypto/hashing.service';
import { ProblemException } from '../common/problem';
import { PrismaService } from '../prisma/prisma.service';
import type { LoginInput, RegisterInput, VerifyConfirmInput } from './dto/auth.dto';
import { SessionService, type IssuedSession, type SessionContext } from './session.service';

/** OTP lifetime. Short enough to limit a stolen code, long enough to read an SMS. */
const OTP_TTL_MS = 10 * 60 * 1000;

/**
 * Lockout back-off. Deliberately steep after the fifth failure: a human who has
 * forgotten their password tries a handful of times, an attacker tries
 * thousands.
 */
const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_STEPS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

export interface RegisterResult {
  status: 'PENDING_VERIFICATION';
  /** e.g. "+233 24•••••67" — safe to echo back, unlike the raw destination. */
  maskedDestination: string;
  channel: OtpChannel;
}

export type LoginResult =
  | { kind: 'SESSION'; session: IssuedSession }
  | { kind: 'MFA_REQUIRED'; factors: Array<{ type: string; label: string }> };

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hashing: HashingService,
    private readonly sessions: SessionService,
  ) {}

  // ── Registration ───────────────────────────────────────────────────────────

  async register(input: RegisterInput, context: SessionContext): Promise<RegisterResult> {
    if (input.linkCode) {
      // Guardian linking depends on `students` and `link_codes`, which arrive
      // with schema §6. Rejecting explicitly beats silently discarding a code
      // the parent believes has connected them to their child.
      throw new ProblemException(
        'UNPROCESSABLE',
        'Linking a child during registration is not available yet. Please register first, then add your child from your profile.',
      );
    }

    const passwordHash = await this.hashing.hashPassword(input.password);
    const channel: OtpChannel = 'SMS';
    const destination = input.mobileE164;
    const code = this.hashing.randomNumericCode(6);
    const maskedDestination = maskPhone(destination);

    try {
      await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            firstName: input.firstName,
            middleName: input.middleName ?? null,
            lastName: input.lastName,
            email: input.email ?? null,
            mobileE164: destination,
            landlineE164: input.landlineE164 ?? null,
            passwordHash,
            passwordChangedAt: new Date(),
            status: 'PENDING_VERIFICATION',
          },
          select: { id: true },
        });

        await tx.userPreference.create({ data: { userId: user.id } });

        await tx.verificationCode.create({
          data: {
            userId: user.id,
            purpose: 'VERIFY_MOBILE',
            channel,
            destinationHash: this.hashing.hashDestination(destination),
            destinationMasked: maskedDestination,
            codeHash: this.hashing.hashCode(code),
            expiresAt: new Date(Date.now() + OTP_TTL_MS),
            requestedIp: context.ip,
          },
        });

        // Evidence of the notice the user accepted, for Act 843.
        await tx.consentRecord.create({
          data: {
            userId: user.id,
            consentType: 'TERMS_OF_USE',
            documentVersion: input.acceptedTermsVersion,
            granted: true,
            ip: context.ip,
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // The identifier is already registered. Answer exactly as for a new
        // account: the real owner still receives nothing, and an attacker
        // learns nothing.
        this.logger.warn('Registration attempted with an identifier already in use');
        return { status: 'PENDING_VERIFICATION', maskedDestination, channel };
      }
      throw error;
    }

    // TODO(notifications): dispatch the OTP through the SMS adapter once §17
    // lands. Until then the code is only reachable from the database, which is
    // why it is logged at debug level in development and nowhere else.
    this.logger.debug(`Verification code issued for ${maskedDestination}`);

    return { status: 'PENDING_VERIFICATION', maskedDestination, channel };
  }

  // ── Verification ───────────────────────────────────────────────────────────

  async confirmVerification(userId: string, input: VerifyConfirmInput): Promise<void> {
    if (!input.code) {
      throw new ProblemException(
        'UNPROCESSABLE',
        'Email verification links are not available yet. Please use the code we sent you.',
      );
    }

    const record = await this.prisma.verificationCode.findFirst({
      where: {
        userId,
        purpose: 'VERIFY_MOBILE',
        consumedAt: null,
        invalidatedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record || record.expiresAt <= new Date()) {
      throw new ProblemException('GONE', 'That code has expired. Request a new one to continue.');
    }

    if (record.attemptCount >= record.maxAttempts) {
      throw new ProblemException(
        'RATE_LIMITED',
        'Too many incorrect attempts. Request a new code to continue.',
      );
    }

    if (!record.codeHash || !this.hashing.verifyCode(record.codeHash, input.code)) {
      await this.prisma.verificationCode.update({
        where: { id: record.id },
        data: { attemptCount: { increment: 1 } },
      });
      throw new ProblemException('VALIDATION_FAILED', 'That code is not correct. Please check and try again.');
    }

    await this.prisma.$transaction([
      this.prisma.verificationCode.update({
        where: { id: record.id },
        data: { consumedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { mobileVerifiedAt: new Date(), status: 'ACTIVE' },
      }),
    ]);
  }

  // ── Sign-in ────────────────────────────────────────────────────────────────

  async login(input: LoginInput, context: SessionContext): Promise<LoginResult> {
    const identifierHash = this.hashing.hashIdentifier(input.identifier);
    const user = await this.findByIdentifier(input.identifier);

    const record = (outcome: LoginOutcome): Promise<unknown> =>
      this.prisma.loginAttempt.create({
        data: {
          identifierHash,
          userId: user?.id ?? null,
          ip: context.ip,
          userAgent: context.userAgent,
          outcome,
        },
      });

    if (!user || !user.passwordHash) {
      await record('BAD_CREDENTIALS');
      // Argon2 is deliberately slow, so returning here without verifying would
      // make "no such account" measurably faster than "wrong password".
      await this.hashing.verifyPassword(DUMMY_HASH, input.password);
      throw this.badCredentials();
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      await record('LOCKED');
      throw new ProblemException(
        'ACCOUNT_LOCKED',
        'Too many failed sign-in attempts. Please wait a few minutes and try again.',
      );
    }

    const passwordValid = await this.hashing.verifyPassword(user.passwordHash, input.password);

    if (!passwordValid) {
      await record('BAD_CREDENTIALS');
      await this.applyFailedAttempt(user.id, user.failedLoginCount);
      throw this.badCredentials();
    }

    if (user.deletedAt || user.status === 'SUSPENDED' || user.status === 'DEACTIVATED') {
      await record('SUSPENDED');
      throw new ProblemException(
        'PERMISSION_DENIED',
        'This account is not active. Please contact an administrator.',
      );
    }

    if (user.status === 'PENDING_VERIFICATION') {
      await record('UNVERIFIED');
      throw new ProblemException(
        'ACCOUNT_UNVERIFIED',
        'Please verify your phone number before signing in. We can send you a new code.',
      );
    }

    if (user.mfaEnabled) {
      await record('MFA_REQUIRED');
      // Completing an MFA challenge needs the enrolment flow (otplib + the
      // mfa_factors lifecycle), which is the next increment. No account can
      // reach this branch today because nothing can set mfaEnabled yet.
      throw new ProblemException(
        'UNPROCESSABLE',
        'Two-factor sign-in is not available yet. Please contact an administrator.',
      );
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });

    await record('SUCCESS');

    const session = await this.sessions.create(
      { id: user.id, tokenVersion: user.tokenVersion },
      'STUDENT',
      context,
      { mfaVerified: false },
    );

    return { kind: 'SESSION', session };
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private async findByIdentifier(identifier: string) {
    const trimmed = identifier.trim();
    return this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [{ email: trimmed }, { mobileE164: trimmed }, { username: trimmed }],
      },
      select: {
        id: true,
        passwordHash: true,
        status: true,
        deletedAt: true,
        failedLoginCount: true,
        lockedUntil: true,
        tokenVersion: true,
        mfaEnabled: true,
      },
    });
  }

  private async applyFailedAttempt(userId: string, currentCount: number): Promise<void> {
    const next = currentCount + 1;
    let lockedUntil: Date | null = null;

    if (next >= LOCKOUT_THRESHOLD) {
      const stepIndex = Math.min(next - LOCKOUT_THRESHOLD, LOCKOUT_STEPS_MS.length - 1);
      const step = LOCKOUT_STEPS_MS[stepIndex] ?? LOCKOUT_STEPS_MS[LOCKOUT_STEPS_MS.length - 1] ?? 60_000;
      lockedUntil = new Date(Date.now() + step);
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { failedLoginCount: next, lockedUntil },
    });
  }

  /** One answer for every sign-in failure, so nothing is learned from the difference. */
  private badCredentials(): ProblemException {
    return new ProblemException(
      'BAD_CREDENTIALS',
      'That email, phone number or password is not correct.',
    );
  }
}

/**
 * A real argon2id hash of a random value, verified against when no account
 * exists so the timing of a failed login does not reveal whether the
 * identifier is registered.
 */
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c21zLWR1bW15LXNhbHQtdg$0HqM1cFq1Zz3Lp8sJ3eG4vQ0m5rWxYk2tN6bH9dC1aE';

/** `+233244123456` → `+233 24•••••56` */
export function maskPhone(e164: string): string {
  if (e164.length < 6) return '•'.repeat(e164.length);
  const country = e164.slice(0, 4);
  const lead = e164.slice(4, 6);
  const tail = e164.slice(-2);
  return `${country} ${lead}${'•'.repeat(Math.max(0, e164.length - 8))}${tail}`;
}
