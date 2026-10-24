/** The same app on a phone-sized screen: no sideways scrolling, a working menu. */

import { expect, test } from '@playwright/test';

test('works on a phone', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Phone number, email or username').fill('+233200000002');
  await page.getByLabel('Password').fill('DevAdmin!2026');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // The menu starts closed and opens on demand.
  const menu = page.getByRole('button', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await menu.click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Pupils' }).click();
  await expect(page.getByRole('heading', { name: 'Pupils' })).toBeVisible();

  // Nothing wider than the screen: tables scroll inside their own box.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
