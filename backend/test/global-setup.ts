/**
 * Prepares the test database once, before any suite runs.
 *
 * Migrate, wipe, seed — in that order. Wiping gives every run the same starting
 * point, so a suite cannot pass only because a previous run happened to leave
 * the right rows behind.
 *
 * `prisma migrate reset` would do all three, but it is blocked for automated
 * callers precisely because it is indiscriminate. Truncating specific tables
 * behind an explicit database-name check is the narrower, safer equivalent.
 */

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { assertIsTestDatabase, testDatabaseUrl } from './test-database';

const REPO_ROOT = join(__dirname, '..', '..');

export default async function globalSetup(): Promise<void> {
  const databaseUrl = testDatabaseUrl();
  assertIsTestDatabase(databaseUrl);

  const env = { ...process.env, DATABASE_URL: databaseUrl };
  const run = (args: string[]): void => {
    execFileSync('npx', args, { cwd: REPO_ROOT, env, stdio: 'pipe', shell: true });
  };

  // Creates the database if absent, then brings it to the current schema.
  run(['prisma', 'migrate', 'deploy']);

  await truncateApplicationTables(databaseUrl);

  // Permissions and system roles: every authorization test depends on them.
  run(['prisma', 'db', 'seed']);
}

/**
 * Empties every application table, leaving the migration history intact.
 *
 * Discovered from the catalogue rather than hardcoded, so a table added later
 * cannot be silently left dirty between runs. `_prisma_migrations` is excluded
 * deliberately: wiping it would make the next deploy replay everything.
 */
async function truncateApplicationTables(databaseUrl: string): Promise<void> {
  assertIsTestDatabase(databaseUrl);

  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

  try {
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
    `;

    if (tables.length === 0) return;

    const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
    // CASCADE because the tables reference each other; RESTART IDENTITY so
    // sequence-backed columns start from the same place every run.
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
  } finally {
    await prisma.$disconnect();
  }
}
