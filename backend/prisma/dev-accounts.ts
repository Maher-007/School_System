/**
 * Creates sign-in accounts for manual testing against the DEV database.
 *
 * NOT a seed and never run in production: it sets known passwords, which is
 * exactly what you want for poking at endpoints by hand and exactly what you
 * never want anywhere real. It refuses to run against any database whose name
 * is not the local dev one, for the same reason the test setup refuses to
 * truncate anything but sms_test.
 *
 *   npx ts-node --compiler-options {"module":"CommonJS"} backend/prisma/dev-accounts.ts
 *
 * Idempotent: re-running it resets the passwords and leaves everything else
 * alone, so it is safe to use to recover a forgotten dev login.
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { hash } from '@node-rs/argon2';

const DEV_DATABASE_NAME = 'sms';

/** The same argon2id parameters the application uses (§4.1.2). */
const ARGON2_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

interface DevAccount {
  roleKey: 'SUPERADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT' | 'PARENT';
  firstName: string;
  lastName: string;
  mobileE164: string;
  password: string;
}

const ACCOUNTS: DevAccount[] = [
  {
    roleKey: 'SUPERADMIN',
    firstName: 'Dev',
    lastName: 'Superadmin',
    mobileE164: '+233200000001',
    password: 'DevSuperadmin!2026',
  },
  {
    roleKey: 'ADMIN',
    firstName: 'Dev',
    lastName: 'Admin',
    mobileE164: '+233200000002',
    password: 'DevAdmin!2026',
  },
  {
    roleKey: 'TEACHER',
    firstName: 'Dev',
    lastName: 'Teacher',
    mobileE164: '+233200000003',
    password: 'DevTeacher!2026',
  },
  {
    roleKey: 'PARENT',
    firstName: 'Dev',
    lastName: 'Parent',
    mobileE164: '+233200000004',
    password: 'DevParent!2026',
  },
];

/**
 * The ONLY two databases these scripts may write known passwords into:
 *
 *   - the local Docker dev database, named `sms`
 *   - the dev Supabase project, matched by its exact host from
 *     SUPABASE_DATABASE_URL — not by "anything on supabase.com", which would
 *     let it run against a production project that merely shares a provider
 *
 * Known passwords in a real database are a standing invitation. Widening this
 * guard is a deliberate act, which is why it names hosts rather than patterns.
 */
function assertIsDevDatabase(url: string): void {
  const target = new URL(url);
  const name = target.pathname.replace(/^\//, '');

  const isLocalDev =
    name === DEV_DATABASE_NAME &&
    ['localhost', '127.0.0.1', '::1'].includes(target.hostname);

  const devSupabase = process.env.SUPABASE_DATABASE_URL;
  const isDevSupabase =
    devSupabase !== undefined && new URL(devSupabase).hostname === target.hostname;

  if (!isLocalDev && !isDevSupabase) {
    throw new Error(
      `Refusing to write dev data to ${target.hostname}/${name}. ` +
        'These scripts only run against the local "sms" database or the dev ' +
        'Supabase project named in SUPABASE_DATABASE_URL.',
    );
  }
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');
  assertIsDevDatabase(url);

  const prisma = new PrismaClient();

  try {
    console.log('Creating dev sign-in accounts…\n');

    for (const account of ACCOUNTS) {
      const role = await prisma.role.findUnique({ where: { key: account.roleKey } });
      if (!role) {
        throw new Error(
          `Role ${account.roleKey} is missing. Run \`npx prisma db seed\` from the repository root first.`,
        );
      }

      const passwordHash = await hash(account.password, ARGON2_OPTIONS);

      // mobileE164 is unique only through a PARTIAL index scoped to
      // deleted_at IS NULL, which Prisma cannot use as a where-clause.
      const existing = await prisma.user.findFirst({
        where: { mobileE164: account.mobileE164, deletedAt: null },
        select: { id: true },
      });

      const user = existing
        ? await prisma.user.update({
            where: { id: existing.id },
            data: { passwordHash, status: 'ACTIVE', failedLoginCount: 0, lockedUntil: null },
            select: { id: true },
          })
        : await prisma.user.create({
            data: {
              firstName: account.firstName,
              lastName: account.lastName,
              mobileE164: account.mobileE164,
              passwordHash,
              status: 'ACTIVE',
              mobileVerifiedAt: new Date(),
              // No consent record is written. Terms acceptance lives in
              // consent_records and is a statement that a person agreed to
              // something; inventing one for a dev fixture would be a false
              // record, and these accounts do not need it to call endpoints.
            },
            select: { id: true },
          });

      const assignment = await prisma.userRoleAssignment.findFirst({
        where: { userId: user.id, roleId: role.id, revokedAt: null },
        select: { id: true },
      });

      if (!assignment) {
        await prisma.userRoleAssignment.create({
          data: {
            userId: user.id,
            roleId: role.id,
            scopeType: 'INSTITUTION',
            scopeId: null,
            grantedById: user.id,
          },
        });
      }

      console.log(
        `  ${account.roleKey.padEnd(11)} ${account.mobileE164}  ${account.password}` +
          `${existing ? '  (password reset)' : ''}`,
      );
    }

    console.log('\nDone. These are DEV credentials — never use this script anywhere real.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('Failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
