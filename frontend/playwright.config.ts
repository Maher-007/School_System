import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end: the real app in a real browser, against the real API.
 *
 * Start the API on the LOCAL database first, because these tests write to it
 * (a lesson, a register):
 *
 *     scripts\start-backend-local.cmd
 *     npm run e2e
 *
 * The dev server is started here if it is not already running.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  // Generous: this machine is often busy, and a first page load compiles the app.
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5190',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /phone\.spec\.ts/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, testMatch: /phone\.spec\.ts/ },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5190',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
