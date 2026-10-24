/**
 * Environment validation.
 *
 * The API refuses to start if anything required is missing or malformed. A
 * missing secret should fail loudly at boot, not silently at 2am when the first
 * parent tries to pay school fees (brief §17B: secrets never in the repository,
 * always from the environment or a secrets manager).
 */

import { z } from 'zod';

/** Secrets must be long enough to be worth having. */
const secret = (min = 32) => z.string().min(min, `must be at least ${min} characters`);

export const envSchema = z
  .object({
    // ── Runtime ──────────────────────────────────────────────────────────────
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5190')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),

    // ── Database ─────────────────────────────────────────────────────────────
    DATABASE_URL: z.string().url(),
    /**
     * Migrations run as an owner role; the app runs as a restricted role with no
     * UPDATE/DELETE on append-only tables and without BYPASSRLS (API §4.2.4).
     * Defaults to DATABASE_URL in development.
     */
    DATABASE_MIGRATION_URL: z.string().url().optional(),

    // ── Redis ────────────────────────────────────────────────────────────────
    REDIS_URL: z.string().url(),

    // ── Auth (API §4.1) ──────────────────────────────────────────────────────
    JWT_ACCESS_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    JWT_ACCESS_TTL: z.string().default('10m'),
    JWT_REFRESH_TTL: z.string().default('30d'),

    /** Pepper for short-code hashes: OTPs, link codes, recovery codes. */
    CODE_HASH_PEPPER: secret(),

    /** AES-256-GCM key for TOTP secrets, gateway credentials, welfare notes. */
    ENCRYPTION_KEY: secret(),
    ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).default(1),

    /** Signing key for opaque refs shown to parents and students (E1). */
    OPAQUE_REF_SECRET: secret(),

    // ── Institution defaults ─────────────────────────────────────────────────
    INSTITUTION_TIMEZONE: z.string().default('Africa/Accra'),
    INSTITUTION_CURRENCY: z.string().length(3).default('GHS'),
    INSTITUTION_COUNTRY: z.string().length(2).default('GH'),

    // ── Integrations ─────────────────────────────────────────────────────────
    // Optional: an adapter stays disabled while its credentials are unset, so
    // the system boots and runs without any third party configured.
    PAYSTACK_SECRET_KEY: z.string().optional(),
    PAYSTACK_WEBHOOK_SECRET: z.string().optional(),
    SMS_PROVIDER: z.string().optional(),
    SMS_API_KEY: z.string().optional(),
    SMS_SENDER_ID: z.string().optional(),
    SMTP_URL: z.string().optional(),
    EMAIL_FROM: z.string().email().optional(),

    // ── Storage ──────────────────────────────────────────────────────────────
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_PATH: z.string().default('./storage'),
    S3_ENDPOINT: z.string().optional(),
    S3_BUCKET: z.string().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_REGION: z.string().optional(),

    // ── Logging ──────────────────────────────────────────────────────────────
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;

    // Production-only guards. These exist because the cost of getting them
    // wrong is a breach, and the cost of checking is one boot-time comparison.
    const placeholders = (
      [
        ['JWT_ACCESS_SECRET', env.JWT_ACCESS_SECRET],
        ['JWT_REFRESH_SECRET', env.JWT_REFRESH_SECRET],
        ['CODE_HASH_PEPPER', env.CODE_HASH_PEPPER],
        ['ENCRYPTION_KEY', env.ENCRYPTION_KEY],
        ['OPAQUE_REF_SECRET', env.OPAQUE_REF_SECRET],
      ] as const
    ).filter(([, value]) => value.includes('dev_only') || value.includes('change_me'));

    for (const [key] of placeholders) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: 'still holds a development placeholder — generate a real secret',
      });
    }

    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'must differ from JWT_ACCESS_SECRET',
      });
    }

    if (env.STORAGE_DRIVER === 's3' && !env.S3_BUCKET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['S3_BUCKET'],
        message: 'is required when STORAGE_DRIVER is "s3"',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Passed to ConfigModule as `validate`. On failure it throws with every problem
 * listed at once, so a misconfigured deployment is fixed in one pass rather
 * than one restart per missing key.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    const lines = result.error.issues.map((i) => `  • ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(
      `Invalid environment configuration:\n${lines.join('\n')}\n\n` +
        `Copy .env.example to .env and fill in the missing values.`,
    );
  }

  return result.data;
}
