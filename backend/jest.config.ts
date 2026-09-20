import type { Config } from 'jest';

/**
 * Unit and integration tests.
 *
 * `.spec.ts` covers pure logic and runs with no infrastructure. `.e2e-spec.ts`
 * covers the adversarial access tests the design treats as a merge requirement
 * (02-api-surface.md §4.2.5) and needs Postgres and Redis running.
 */
const config: Config = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleFileExtensions: ['js', 'json', 'ts'],
  roots: ['<rootDir>/src', '<rootDir>/test'],
  testRegex: '.*\.(spec|e2e-spec)\.ts$',
  transform: {
    '^.+\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
  },
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.module.ts', '!src/main.ts'],
  // Integration tests wait on a real database; the default 5s is too tight.
  testTimeout: 20_000,
  // Every e2e suite talks to the SAME database, so running them in parallel
  // lets one suite's fixtures collide with another's. Serial is slower and
  // correct; a suite that fails one run in fifty is worse than one that fails
  // every time, because it teaches people to re-run rather than look.
  maxWorkers: 1,

  // Prepares the dedicated test database once: migrate, wipe, seed.
  globalSetup: '<rootDir>/test/global-setup.ts',
  // Runs in every worker BEFORE application modules load, so DATABASE_URL
  // points at sms_test by the time any PrismaClient is constructed.
  setupFiles: ['<rootDir>/test/setup-env.ts'],
};

export default config;
