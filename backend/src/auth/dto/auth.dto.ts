/**
 * Request shapes for the /auth routes — 02-api-surface.md §5.1.
 *
 * These schemas are the contract, and they live here rather than in the
 * controller so the web client can import the same definitions and the two
 * cannot drift (§3.7).
 */

import { z } from 'zod';

/**
 * E.164, matching the database CHECK exactly. Ghana numbers default to +233 at
 * input; the API only ever accepts the normalised form, so there is one
 * representation in the system rather than three.
 */
export const e164 = z
  .string()
  .regex(/^\+[1-9][0-9]{7,14}$/, 'Enter the number in full international format, for example +233244123456.');

/**
 * Password policy (brief §16A).
 *
 * Length is the requirement that actually matters; composition rules mostly
 * push people towards predictable substitutions. A breached-password check is
 * still outstanding and is tracked separately — it needs a k-anonymity lookup
 * or a local list, and neither is wired yet.
 */
export const password = z
  .string()
  .min(12, 'Use at least 12 characters. A short phrase you will remember works well.')
  .max(256);

const name = z.string().trim().min(1).max(100);

/** POST /auth/register */
export const registerSchema = z
  .object({
    firstName: name,
    middleName: name.optional(),
    lastName: name,
    email: z.string().email('Enter a valid email address.').optional(),
    mobileE164: e164,
    /** Home/landline number, captured at registration per brief §16A. */
    landlineE164: e164.optional(),
    password,
    /**
     * A parent claims a child with an admin-issued code. Without one they can
     * still register, then file a guardian link request for admin approval —
     * nobody self-claims a child by guessing an admission number (schema §6).
     */
    linkCode: z.string().trim().min(6).max(32).optional(),
    acceptedTermsVersion: z.string().min(1),
  })
  .strict();
export type RegisterInput = z.infer<typeof registerSchema>;

/** POST /auth/verify/request */
export const verifyRequestSchema = z
  .object({ channel: z.enum(['SMS', 'EMAIL']) })
  .strict();
export type VerifyRequestInput = z.infer<typeof verifyRequestSchema>;

/**
 * POST /auth/verify/confirm — either a 6-digit OTP or a signed email link
 * token, never both.
 */
export const verifyConfirmSchema = z
  .object({
    code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code we sent you.').optional(),
    linkToken: z.string().min(16).optional(),
  })
  .strict()
  .refine((v) => Boolean(v.code) !== Boolean(v.linkToken), {
    message: 'Provide either the code or the verification link, not both.',
  });
export type VerifyConfirmInput = z.infer<typeof verifyConfirmSchema>;

/** POST /auth/login — identifier is an email, mobile number or username. */
export const loginSchema = z
  .object({
    identifier: z.string().trim().min(1, 'Enter your email, phone number or username.').max(320),
    password: z.string().min(1, 'Enter your password.').max(256),
    deviceLabel: z.string().trim().max(120).optional(),
  })
  .strict();
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * POST /auth/login/mfa — the challenge token is single-use and short-lived,
 * and is NOT an access token.
 */
export const loginMfaSchema = z
  .object({
    challengeToken: z.string().min(16),
    factorType: z.enum(['TOTP', 'SMS']),
    code: z.string().trim().min(6).max(12),
    /** "Remember this device for 30 days" — skips the login prompt only. */
    trustDevice: z.boolean().optional().default(false),
  })
  .strict();
export type LoginMfaInput = z.infer<typeof loginMfaSchema>;

/**
 * POST /auth/step-up — a fresh challenge for a sensitive action (§4.1.4).
 *
 * PASSWORD ONLY, for now. The brief calls for a fresh 2FA challenge, and the
 * schema carries mfa_factors ready for it, but no enrolment flow exists yet
 * and the SMS provider is still undecided (D4). A TOTP branch here would be
 * unreachable code guarding the most sensitive operations in the system —
 * worse than an honest password re-confirmation, because it would look like
 * two factors while being none.
 *
 * `method` is present so that adding TOTP later widens the union without
 * changing the shape clients already send.
 */
export const stepUpSchema = z
  .object({
    method: z.literal('PASSWORD'),
    password: z.string().min(1).max(200),
  })
  .strict();
export type StepUpInput = z.infer<typeof stepUpSchema>;

/** POST /auth/password/forgot — always answered with 202, whatever the outcome. */
export const forgotPasswordSchema = z
  .object({ identifier: z.string().trim().min(1).max(320) })
  .strict();
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

/** POST /auth/password/reset */
export const resetPasswordSchema = z
  .object({ token: z.string().min(16), password })
  .strict();
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** POST /auth/link-codes/redeem */
export const redeemLinkCodeSchema = z
  .object({ code: z.string().trim().min(6).max(32) })
  .strict();
export type RedeemLinkCodeInput = z.infer<typeof redeemLinkCodeSchema>;
