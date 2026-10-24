/**
 * The main journey for each role, end to end, against the local demo data
 * (backend/prisma/dev-demo.ts): Mathematics taught to the Mensah children,
 * their term's report cards already published.
 */

import { expect, test, type Page } from '@playwright/test';

const ACCOUNTS = {
  superadmin: { phone: '+233200000001', password: 'DevSuperadmin!2026' },
  admin: { phone: '+233200000002', password: 'DevAdmin!2026' },
  // Typed the way people say it, not in E.164: the API normalises it.
  teacher: { phone: '020 000 0003', password: 'DevTeacher!2026' },
  parent: { phone: '+233200000004', password: 'DevParent!2026' },
};

async function signIn(page: Page, who: keyof typeof ACCOUNTS) {
  await page.goto('/');
  await page.getByLabel('Phone number, email or username').fill(ACCOUNTS[who].phone);
  await page.getByLabel('Password').fill(ACCOUNTS[who].password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

// Signing in is rate limited to 10 a minute from one address, and every test
// here comes through the same dev-server proxy. The journeys are grouped so
// the whole file signs in 7 times.
test.beforeAll(async ({ request }) => {
  const ready = await request.get('http://127.0.0.1:3001/readyz').catch(() => null);
  expect(ready?.ok(), 'Start the API first: scripts\\start-backend-local.cmd').toBeTruthy();
  // Another project's dev server once answered on this port and every test
  // drove the wrong app. Check it is this one before anything else.
  const home = await request.get('/');
  expect(await home.text(), 'Something else is serving the frontend port').toContain(
    '<title>School Management System</title>',
  );
});

test.beforeEach(async ({ page }) => {
  // Any uncaught error in the page fails the test that caused it.
  page.on('pageerror', (error) => {
    throw error;
  });
});

test('a wrong password is refused with the API’s own words', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Phone number, email or username').fill(ACCOUNTS.admin.phone);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('alert')).toContainText('That phone number or password is not correct.');
  await expect(page.getByRole('alert')).toContainText('Reference:');
});

test('a teacher takes a register', async ({ page }) => {
  await signIn(page, 'teacher');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Dev');
  await expect(page.getByText('Mathematics', { exact: false }).first()).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Registers' }).click();
  await page.getByRole('button', { name: 'New lesson' }).click();
  await page.getByLabel('Starts').fill('10:00');
  await page.getByLabel('Ends').fill('10:40');
  await page.getByRole('button', { name: 'Create and take register' }).click();

  await expect(page.getByRole('heading', { name: 'Register' })).toBeVisible();
  await expect(page.getByText('Ama Mensah', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark everyone else present' }).click();
  // One pupil late, with minutes.
  const kofi = page.getByRole('listitem').filter({ hasText: 'Kofi Mensah' });
  await kofi.getByRole('button', { name: 'Late' }).click();
  await kofi.getByLabel('Minutes late').fill('7');
  await page.getByRole('button', { name: 'Save register' }).click();

  await expect(page.getByText(/Register saved for 4 pupils/)).toBeVisible();
});

test('a teacher is told a published mark cannot be changed, before trying', async ({ page }) => {
  await signIn(page, 'teacher');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Marks' }).click();
  await page.getByRole('link', { name: 'Open marks →' }).first().click();

  await expect(page.getByRole('heading', { name: 'Mathematics marks' })).toBeVisible();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByText(/on published report cards/)).toBeVisible();
  await expect(page.getByRole('textbox').first()).not.toBeEditable();
  await expect(page.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Submit results' })).toHaveCount(0);
});

test('an administrator finds a pupil and sees the school calendar', async ({ page }) => {
  await signIn(page, 'admin');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await nav.getByRole('link', { name: 'Pupils' }).click();
  await expect(page.getByRole('link', { name: 'Yaa Mensah' })).toBeVisible();

  await page.getByLabel('Search').fill('kofi');
  await expect(page.getByRole('link', { name: 'Kofi Mensah' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Yaa Mensah' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Kofi Mensah' }).click();
  await expect(page.getByRole('heading', { name: 'Kofi Mensah' })).toBeVisible();
  await expect(page.getByText('DEMO-002')).toBeVisible();

  await nav.getByRole('link', { name: 'Years and terms' }).click();
  await expect(page.getByText('Demo Junior High').first()).toBeVisible();
  await expect(page.getByText('2025/2026').first()).toBeVisible();
});

test('a parent reads their child’s published card, and nothing of the school’s', async ({ page }) => {
  await signIn(page, 'parent');
  await expect(page.getByText('Ama Mensah')).toBeVisible();

  await page.getByRole('link', { name: 'Report cards →' }).click();
  await page.getByRole('link', { name: 'Open report card' }).first().click();

  await expect(page.getByRole('heading', { name: 'Ama Mensah' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Mathematics/ })).toBeVisible();
  await expect(page.getByText('Position in class')).toBeVisible();

  // An administrator's page, typed into the address bar, leads home instead.
  await page.goto('/students');
  await expect(page).toHaveURL(/\/$/);
});

test('a superadmin confirms their password before seeing grading scales', async ({ page }) => {
  await signIn(page, 'superadmin');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Grading scales' }).click();

  await expect(page.getByRole('heading', { name: 'Confirm it is you' })).toBeVisible();
  await page.getByLabel('Password').fill(ACCOUNTS.superadmin.password);
  await page.getByRole('button', { name: 'Confirm' }).click();

  await expect(page.getByText('version 1').first()).toBeVisible();
});

test('a reload keeps you signed in, and signing out ends it', async ({ page }) => {
  await signIn(page, 'admin');
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});
