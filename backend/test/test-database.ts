/**
 * The dedicated test database.
 *
 * Tests previously ran against the development database. That worked while the
 * suite was small, but it meant a failed run could leave fixtures behind in the
 * database someone was also developing against, and it made "clean slate"
 * impossible. Enrollments, attendance and results all create far more fixture
 * data than anything so far, so the separation happens before them rather than
 * after.
 */

import { config as loadEnv } from 'dotenv';
import { join } from 'node:path';

// The .env lives at the REPOSITORY ROOT, but Jest runs with backend/ as the
// working directory, so a bare 'dotenv/config' import finds nothing. The app
// solves the same problem with ConfigModule's ['../.env', '.env'] list.
loadEnv({ path: join(__dirname, '..', '..', '.env') });
// A backend-local .env may still override for a developer who wants one;
// dotenv never overwrites a variable that is already set.
loadEnv({ path: join(__dirname, '..', '.env') });

export const TEST_DATABASE_NAME = 'sms_test';

/** The development URL with the database name swapped. */
/**
 * The test database, from TEST_DATABASE_URL and NOTHING ELSE.
 *
 * This used to be derived from DATABASE_URL by swapping only the database
 * name. That was safe while DATABASE_URL pointed at this machine, and became a
 * loaded gun the day the apps moved to a hosted database: the test setup
 * truncates every table, and it would have followed DATABASE_URL to Supabase
 * with the guard approving, because the name was still sms_test.
 *
 * So it is pinned by value now, and there is no fallback. A missing variable
 * fails loudly here rather than quietly deriving something plausible.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. It must point at the LOCAL sms_test database, ' +
        'e.g. postgresql://sms:PASSWORD@localhost:5433/sms_test — it is deliberately ' +
        'never derived from DATABASE_URL.',
    );
  }
  return url;
}

/** Hosts the destructive test setup may touch. Anything else is refused. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

export function assertIsTestDatabase(url: string): void {
  const parsed = new URL(url);
  const name = parsed.pathname.replace(/^\//, '');

  if (name !== TEST_DATABASE_NAME) {
    throw new Error(
      `Refusing to run destructive test setup against database "${name}". ` +
        `Only "${TEST_DATABASE_NAME}" may be reset by the test suite.`,
    );
  }

  // The name alone is not enough: a database called sms_test on a hosted
  // server is still somebody's hosted server.
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to run destructive test setup against host "${parsed.hostname}". ` +
        'The test suite truncates every table and only ever runs against this machine.',
    );
  }
}
