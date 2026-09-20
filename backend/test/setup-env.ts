/**
 * Runs in every Jest worker BEFORE any application module is imported.
 *
 * Order matters: @nestjs/config uses dotenv, which does not overwrite variables
 * already present in process.env. Setting DATABASE_URL here therefore wins over
 * the .env file, and every PrismaClient created during the run points at the
 * test database rather than the development one.
 */

import { testDatabaseUrl } from './test-database';

process.env.DATABASE_URL = testDatabaseUrl();

// Keeps pino on plain JSON rather than the pino-pretty worker, which drops
// buffered output when a process is torn down — as it does between suites.
process.env.NODE_ENV = 'test';
