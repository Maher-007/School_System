/**
 * The development accounts, and signing in as one of them the way a person
 * would — including the code from an authenticator app for the superadmin
 * and admin, whose roles need two-factor sign-in. Administrators sign in on
 * the admin dashboard, everyone else on the school's website.
 */

import { expect, type Page } from '@playwright/test';
import { DEV_TOTP_SECRET, totp, untilNextCode } from './totp';

export const ACCOUNTS = {
  superadmin: { phone: '+233200000001', password: 'DevSuperadmin!2026' },
  admin: { phone: '+233200000002', password: 'DevAdmin!2026' },
  // Typed the way people say it, not in E.164: the API normalises it.
  teacher: { phone: '020 000 0003', password: 'DevTeacher!2026' },
  parent: { phone: '+233200000004', password: 'DevParent!2026' },
};

/** The admin dashboard, a separate app; the school's website is the config's baseURL. */
export const ADMIN_URL = 'http://localhost:5191';

export async function signIn(page: Page, who: keyof typeof ACCOUNTS) {
  await page.goto(who === 'superadmin' || who === 'admin' ? `${ADMIN_URL}/` : '/');
  await page.getByLabel('Phone number, email or username').fill(ACCOUNTS[who].phone);
  await page.getByLabel('Password').fill(ACCOUNTS[who].password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  // The app's main area exists only once signed in, and unlike the menu it
  // is visible on a phone too.
  const app = page.getByRole('main');
  const code = page.getByLabel('Code', { exact: true });
  await expect(app.or(code)).toBeVisible();
  if (await code.isVisible()) await enterCode(page);
  await expect(app).toBeVisible();
}

/**
 * Each code works once. If another journey signed this account in a moment
 * ago, the code showing now is spent: wait for the next one, as a person
 * would, and try again.
 */
async function enterCode(page: Page) {
  const app = page.getByRole('main');
  const refused = page.getByText(/That code is not right/);
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByLabel('Code', { exact: true }).fill(totp(DEV_TOTP_SECRET));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(app.or(refused)).toBeVisible();
    if (await app.isVisible()) return;
    await page.waitForTimeout(untilNextCode());
  }
}
