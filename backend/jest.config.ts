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
};

export default config;
