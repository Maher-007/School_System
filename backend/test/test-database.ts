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
export function testDatabaseUrl(): string {
  const base = process.env.DATABASE_URL;

  if (!base) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env before running the tests.',
    );
  }

  const url = new URL(base);
  url.pathname = `/${TEST_DATABASE_NAME}`;
  return url.toString();
}

/**
 * Refuses to proceed unless the URL really points at the test database.
 *
 * This guards a TRUNCATE. Pointed at the development database it would be
 * unrecoverable, so the check is a hard failure rather than a warning, and it
 * lives next to the thing it protects.
 */
export function assertIsTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');

  if (name !== TEST_DATABASE_NAME) {
    throw new Error(
      `Refusing to run destructive test setup against database "${name}". ` +
        `Only "${TEST_DATABASE_NAME}" may be reset by the test suite.`,
    );
  }
}
