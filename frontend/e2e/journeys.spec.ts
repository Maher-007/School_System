/**
 * The main journey for each role, end to end, against the local demo data
 * (backend/prisma/dev-demo.ts): Mathematics taught to the Mensah children,
 * their term's report cards already published.
 */

import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, ADMIN_URL, signIn } from './accounts';
import { totp } from './totp';

// Signing in is rate limited to 10 a minute from one address, and every test
// here comes through the dev servers' proxies from one address. The journeys
// are grouped so the whole file signs in 10 times over some minutes, and
// phone.spec.ts once more.
test.beforeAll(async ({ request }) => {
  const ready = await request.get('http://127.0.0.1:3001/readyz').catch(() => null);
  expect(ready?.ok(), 'Start the API first: scripts\\start-backend-local.cmd').toBeTruthy();
  // Another project's dev server once answered on this port and every test
  // drove the wrong app. Check it is this one before anything else.
  const home = await request.get('/');
  expect(await home.text(), 'Something else is serving the frontend port').toContain(
    '<title>School Management System</title>',
  );
  const dashboard = await request.get(`${ADMIN_URL}/`);
  expect(await dashboard.text(), 'Something else is serving the admin dashboard port').toContain(
    '<title>Admin dashboard · School Management System</title>',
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

  // The right password, but on the school's website: an administrator is
  // sent to the admin dashboard before any code is asked for.
  await page.getByLabel('Password').fill(ACCOUNTS.admin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('Administrators sign in on the admin dashboard');
  await expect(page.getByLabel('Code', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Go to the admin dashboard' })).toHaveAttribute('href', ADMIN_URL);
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

  // Two-factor sign-in, on and off again: a teacher's role does not need it,
  // so the account is left as it was.
  await page.getByRole('link', { name: 'Security' }).click();
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await page.getByLabel('Password').fill(ACCOUNTS.teacher.password);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByAltText('QR code to scan with your authenticator app')).toBeVisible();
  const key = (await page.getByText(/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/).textContent()) ?? '';
  await page.getByLabel('Code', { exact: true }).fill(totp(key));
  await page.getByRole('button', { name: 'Turn on two-factor sign-in' }).click();
  await expect(page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')).toHaveCount(10);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  // Confirming the app a moment ago counts as a fresh check, so removing it
  // does not ask again.
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove it' }).click();
  await expect(page.getByText('Off', { exact: true })).toBeVisible();
});

test('a teacher is told a published mark cannot be changed, and asks for a change instead', async ({ page }) => {
  await signIn(page, 'teacher');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Marks' }).click();
  await page.getByRole('region', { name: 'Mathematics', exact: true }).getByRole('link', { name: 'Open marks →' }).click();

  await expect(page.getByRole('heading', { name: 'Mathematics marks' })).toBeVisible();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByText(/on published report cards/)).toBeVisible();
  await expect(page.getByRole('textbox').first()).not.toBeEditable();
  await expect(page.getByRole('button', { name: /Save/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Submit results' })).toHaveCount(0);

  // Asking for a correction instead. An administrator decides it in the next
  // journey, and the parent sees the reissued card in the one after.
  await page.getByRole('button', { name: 'Request a change' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Pupil').selectOption({ label: 'Ama Mensah' });
  await dialog.getByLabel('Part').selectOption({ index: 1 });
  const published = Number(await dialog.locator('p', { hasText: 'Published mark' }).locator('strong').textContent());
  // Alternating between two values, so every run asks for a real change and
  // the demo marks do not drift.
  const corrected = published % 2 === 0 ? published + 1 : published - 1;
  await dialog.getByLabel('Correct mark').fill(String(corrected));
  await dialog.getByLabel('Why it needs to change').fill('Browser test: script re-marked');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('Browser test: script re-marked', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('Waiting').first()).toBeVisible();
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

  // The teacher's request from the journey before. Signing in with a code
  // counts as a fresh check, so approving does not ask again.
  await nav.getByRole('link', { name: 'Grade changes' }).click();
  const request = page.locator('section').filter({ hasText: 'Browser test: script re-marked' }).first();
  await request.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve and reissue' }).click();
  await expect(page.getByText(/report card is reissued as version \d+/)).toBeVisible();
});

test('a parent reads their child’s published card, and nothing of the school’s', async ({ page }) => {
  await signIn(page, 'parent');
  await expect(page.getByText('Ama Mensah')).toBeVisible();

  await page.getByRole('link', { name: 'Report cards →' }).click();
  await page.getByRole('link', { name: 'Open report card' }).first().click();

  await expect(page.getByRole('heading', { name: 'Ama Mensah' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Mathematics/ })).toBeVisible();
  await expect(page.getByText('Position in class')).toBeVisible();
  // Reissued by the correction approved in the journey before.
  await expect(page.getByText(/Version \d+: reissued/)).toBeVisible();

  // Fees, by the child's reference like everything else a parent opens.
  await page.goto('/');
  await page.getByRole('link', { name: 'Fees →' }).first().click();
  await expect(page.getByRole('heading', { name: /^Fees · / })).toBeVisible();
  await expect(page).toHaveURL(/\/children\/stu_[A-Za-z0-9_-]+\/fees$/);

  // An administrator's page is not on the school's website at all.
  await page.goto('/students');
  await expect(page.getByText('There is nothing at this address')).toBeVisible();
});

test('a superadmin signs in with a code, which also unlocks grading scales', async ({ page }) => {
  // signIn enters the code from the authenticator app. That code is a fresh
  // check, so the grading scales open without asking again.
  await signIn(page, 'superadmin');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Grading scales' }).click();

  await expect(page.getByText('version 1').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Confirm it is you' })).toHaveCount(0);
});

test('an administrator sets up a subject, timetables it and has one generated, and its teacher can mark it and sees it', async ({ page, browser }) => {
  // The longest journey, and it waits for a generator run: three minutes.
  test.slow();
  // A new subject each run, so the journey can be repeated. The end undoes
  // what it can: the teacher removed, the pupil dropped, the subject retired.
  // Offerings are never deleted, so an empty one stays in the demo term.
  const code = `E2E-${Date.now().toString(36).toUpperCase()}`;
  const name = `Science ${code}`;

  await signIn(page, 'admin');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Subjects' }).click();
  await expect(page.getByRole('heading', { name: 'Subjects', level: 1 })).toBeVisible();

  // Into the catalogue, then offered in the demo term.
  await page.getByRole('button', { name: 'Add a subject' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Code').fill(code);
  await dialog.getByLabel('Name', { exact: true }).fill(name);
  await dialog.getByLabel('Periods a week').fill('4');
  await dialog.getByRole('button', { name: 'Add subject' }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Offer a subject' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Subject').selectOption({ label: `${name} (${code})` });
  await dialog.getByRole('button', { name: 'Offer it' }).click();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  // Taught by the demo teacher, taken by the whole of JHS 2B.
  await page.getByRole('button', { name: 'Assign a teacher' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Teacher').selectOption({ label: 'Dev Teacher · Mathematics Teacher' });
  await dialog.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Dev Teacher' })).toBeVisible();

  await page.getByRole('button', { name: 'Add pupils' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('From').selectOption({ label: 'Class JHS 2B' });
  // The whole class is ticked to start with. Only Ama here, so a run leaves
  // the class's results and report cards as they were.
  const everyone = dialog.getByRole('checkbox', { name: /^Everyone \(\d+\)$/ });
  await expect(everyone).toBeChecked();
  await everyone.uncheck();
  await dialog.getByRole('checkbox', { name: /^Ama Mensah/ }).check();
  await dialog.getByRole('button', { name: 'Add 1 pupil', exact: true }).click();
  await expect(page.getByText(`1 pupil now takes ${name}.`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pupils (1)' })).toBeVisible();

  // Marked like Mathematics: the demo's 30/70 scheme and its scale.
  await page.getByRole('button', { name: 'Set marking' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Marking scheme').selectOption({ label: 'DEMO 30/70' });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/Marked on DEMO 30\/70/)).toBeVisible();

  // For the timetable: it is JHS 2B's.
  const timetabling = page.getByRole('region', { name: 'Timetabling' });
  await timetabling.getByLabel('Class').selectOption({ label: 'JHS 2B' });
  await timetabling.getByRole('button', { name: 'Save' }).click();
  await expect(timetabling.getByText('Saved.')).toBeVisible();
  const subjectPage = page.url();

  // On the demo term's timetable: its school day and the timetable itself
  // are set up the first time through; then the subject gets a free period.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Timetable' }).click();
  await chooseDemoTimetable(page);
  const week = page.getByRole('table', { name: 'Week' });
  const start = page.getByRole('button', { name: 'Start the timetable' });
  const noDay = page.getByText('This level has no bell schedule yet');
  await expect(week.or(start).or(noDay)).toBeVisible();
  if (await noDay.isVisible()) {
    await page.getByRole('link', { name: 'Set out its school day first' }).click();
    await page.getByRole('button', { name: 'New schedule' }).click();
    const day = page.getByRole('dialog');
    await day.getByLabel('Level', { exact: true }).selectOption({ label: 'Demo Junior High' });
    await day.getByRole('button', { name: 'Make the schedule' }).click();
    await expect(day).toBeHidden();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Timetable' }).click();
    await chooseDemoTimetable(page);
    await expect(week.or(start)).toBeVisible();
  }
  if (await start.isVisible()) await start.click();
  await expect(week).toBeVisible();
  await page.getByLabel('Show by').selectOption('class');
  await page.getByLabel('Class', { exact: true }).selectOption({ label: 'JHS 2B' });
  await week.getByRole('button', { name: /^Place a lesson on / }).first().click();
  const placing = page.getByRole('dialog');
  const subjectOption = placing.getByLabel('Subject').locator('option').filter({ hasText: name });
  await placing.getByLabel('Subject').selectOption({ label: (await subjectOption.textContent())! });
  await expect(placing.getByText('It fits.')).toBeVisible();
  await placing.getByRole('button', { name: 'Place it' }).click();
  await expect(page.getByText(new RegExp(`^${name} placed on `))).toBeVisible();
  await page.getByRole('button', { name: 'Publish' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByText(/^Version \d+ published: /)).toBeVisible();

  // The generator proposes its four periods, made after the server has
  // answered; the review is looked at, and discarded: nothing changes.
  await page.getByRole('button', { name: 'Generate' }).click();
  const generating = page.getByRole('dialog');
  await generating.getByLabel('Make it for').selectOption('OFFERINGS');
  await generating.getByRole('checkbox', { name: `${name} · JHS 2B` }).check();
  await generating.getByRole('button', { name: 'Generate' }).click();
  await expect(page.getByRole('heading', { name: 'Generated timetable', level: 1 })).toBeVisible();
  await expect(page.getByText(/^\d of 4 lessons placed$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('table', { name: 'Proposed week' }).getByText(name).first()).toBeVisible();
  await page.getByRole('button', { name: 'Discard it' }).click();
  await expect(page.getByText('Discarded. The timetable was not changed.')).toBeVisible();
  await page.goto(subjectPage);
  // Settled (the session restored) before the reload below restores it again.
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  // A reload keeps the administrator signed in, on the same page.
  await page.reload();
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();

  // The teacher has it straight away, with its pupils, ready for marks.
  const teacherContext = await browser.newContext();
  const teacher = await teacherContext.newPage();
  await signIn(teacher, 'teacher');
  await teacher.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Marks' }).click();
  await teacher.getByRole('region', { name, exact: true }).getByRole('link', { name: 'Open marks →' }).click();
  await expect(teacher.getByRole('heading', { name: `${name} marks` })).toBeVisible();
  await expect(teacher.getByText('Ama Mensah', { exact: true })).toBeVisible();
  // And it is on their published timetable.
  await teacher.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Timetable' }).click();
  await expect(teacher.getByRole('table', { name: 'Week' }).getByText(name)).toBeVisible();
  await teacherContext.close();

  // Removing the teacher takes it away from them again.
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove teacher' }).click();
  await expect(page.getByText('No teacher yet')).toBeVisible();

  // Dropping asks why; then the subject leaves the catalogue.
  await page.getByRole('button', { name: 'Drop', exact: true }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Why').fill('Browser test, tidying up');
  await dialog.getByRole('button', { name: 'Drop pupil' }).click();
  await expect(page.getByRole('heading', { name: 'Pupils (0)' })).toBeVisible();

  // Off the timetable again, so runs do not fill the demo week.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Timetable' }).click();
  await chooseDemoTimetable(page);
  await page.getByLabel('Show by').selectOption('class');
  await page.getByLabel('Class', { exact: true }).selectOption({ label: 'JHS 2B' });
  await page.getByRole('table', { name: 'Week' }).getByRole('button', { name: new RegExp(name) }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Take it off' }).click();
  await expect(page.getByText(new RegExp(`^${name} on .* is taken off the timetable`))).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Subjects' }).click();
  await page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Retire this subject' }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toHaveCount(0);

  // Signing out ends the session; a reload does not bring it back.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

/** The demo term on the timetable page, which has no class field of its own. */
async function chooseDemoTimetable(page: Page) {
  await page.getByLabel('Year').selectOption({ label: '2025/2026' });
  const term = page.getByLabel('Term');
  const option = term.locator('option').filter({ hasText: /^Term 1( · Demo Junior High)?$/ }).first();
  await expect(option).toBeAttached();
  await term.selectOption({ label: (await option.textContent())! });
}

/** The demo term: 2025/2026's Term 1 for the demo level, whichever years exist besides. */
async function chooseDemoTerm(page: Page) {
  await page.getByLabel('Year').selectOption({ label: '2025/2026' });
  const term = page.getByLabel('Term');
  const option = term.locator('option').filter({ hasText: /^Term 1( · Demo Junior High)?$/ }).first();
  await expect(option).toBeAttached();
  await term.selectOption({ label: (await option.textContent())! });
  await page.getByLabel('Class').selectOption({ label: 'JHS 2B' });
}

test('a bursar bills a class, takes payments, reverses a bounced cheque, sets up plans and discounts, and the books still add up', async ({ page }) => {
  await signIn(page, 'superadmin');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Fees' }).click();

  // The demo level's tuition goes on the price list the first time through.
  await page.getByRole('link', { name: 'Price list' }).click();
  await expect(page.getByRole('table').or(page.getByText('No fees yet'))).toBeVisible();
  if ((await page.getByText('Demo tuition', { exact: true }).count()) === 0) {
    await page.getByRole('button', { name: 'Add a fee' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Kind of fee').selectOption({ label: 'Tuition' });
    await dialog.getByLabel('Name on the bill').fill('Demo tuition');
    await dialog.getByLabel('Amount (GH₵)').fill('1,200');
    await dialog.getByLabel('Level').selectOption({ label: 'Demo Junior High' });
    await dialog.getByRole('button', { name: 'Add the fee' }).click();
    await expect(dialog).toBeHidden();
  }
  await expect(page.getByText('Demo tuition', { exact: true })).toBeVisible();

  // A term is billed once: the first run issues the class's bills, later
  // runs are told each pupil is billed already.
  await page.getByRole('link', { name: '← Fees' }).click();
  await page.getByRole('link', { name: 'Prepare bills' }).click();
  await chooseDemoTerm(page);
  await page.getByRole('button', { name: 'Preview bills' }).click();
  const issue = page.getByRole('button', { name: /^Issue \d+ bills?$/ });
  await expect(issue.or(page.getByText('Nothing to bill'))).toBeVisible();
  if (await issue.isVisible()) {
    await issue.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Issue the bills' }).click();
    await expect(page.getByText(/bills? issued/)).toBeVisible();
  } else {
    await expect(page.getByText('Already billed for this term').first()).toBeVisible();
  }

  // A cash payment at the office, receipted.
  await page.getByRole('link', { name: '← Fees' }).click();
  await chooseDemoTerm(page);
  await page.getByRole('link', { name: /^Ama Mensah/ }).first().click();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Amount (GH₵)').fill('1');
  await dialog.getByLabel('Paid in by').fill('Efua Mensah');
  await dialog.getByRole('button', { name: 'Record GH₵ 1.00' }).click();
  const receipt = page.getByRole('region', { name: /^Receipt RCT-\d{4}-\d{6}$/ });
  await expect(receipt).toBeVisible();
  await expect(receipt.getByText('GH₵ 1.00', { exact: true })).toBeVisible();

  // A cheque that bounces: recorded, then reversed. Reversing needs a fresh
  // check, and the code given at sign-in a moment ago is one.
  await page.getByRole('link', { name: '← Ama Mensah' }).click();
  await page.getByRole('button', { name: 'Record a payment' }).click();
  const cheque = page.getByRole('dialog');
  await cheque.getByLabel('Amount (GH₵)').fill('2');
  await cheque.getByLabel('Paid by').selectOption('CHEQUE');
  await cheque.getByLabel('Slip, cheque or transaction number').fill(`E2E-${Date.now()}`);
  await cheque.getByLabel('Paid in by').fill('Efua Mensah');
  await cheque.getByRole('button', { name: 'Record GH₵ 2.00' }).click();
  const chequeReceipt = page.getByRole('region', { name: /^Receipt RCT-\d{4}-\d{6}$/ });
  await expect(chequeReceipt).toBeVisible();
  const number = (await chequeReceipt.getAttribute('aria-label'))!.replace('Receipt ', '');
  await page.getByRole('link', { name: '← Ama Mensah' }).click();
  await page.getByRole('button', { name: `Reverse ${number}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reverse the payment' }).click();
  await expect(page.getByText(`Payment ${number} is reversed. What it paid for is owed again.`)).toBeVisible();
  await expect(page.getByText('Reversed: The cheque bounced').first()).toBeVisible();

  // A payment plan and a bursary scheme, made the first time through.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Fees' }).click();
  await page.getByRole('link', { name: 'Payment plans' }).click();
  await expect(page.getByRole('table').or(page.getByText('No payment plans yet'))).toBeVisible();
  if ((await page.getByText('Demo two parts', { exact: true }).count()) === 0) {
    await page.getByRole('button', { name: 'New plan' }).click();
    const plan = page.getByRole('dialog');
    await plan.getByLabel('Name').fill('Demo two parts');
    await plan.getByRole('button', { name: 'Make the plan' }).click(); // 50% now, 50% after 30 days
    await expect(plan).toBeHidden();
  }
  await expect(page.getByRole('cell', { name: '50% first, 50% after 30 days' }).first()).toBeVisible();

  await page.getByRole('link', { name: '← Fees' }).click();
  await page.getByRole('link', { name: 'Discounts' }).click();
  await page.getByRole('tab', { name: 'Schemes' }).click();
  await expect(page.getByRole('table').or(page.getByText('No schemes yet'))).toBeVisible();
  if ((await page.getByText('Demo bursary', { exact: true }).count()) === 0) {
    await page.getByRole('button', { name: 'New scheme' }).click();
    const scheme = page.getByRole('dialog');
    await scheme.getByLabel('Name').fill('Demo bursary');
    await scheme.getByLabel('Kind').selectOption({ label: 'Bursary' });
    await scheme.getByLabel('Percentage').fill('10');
    await scheme.getByRole('button', { name: 'Make the scheme' }).click();
    await expect(scheme).toBeHidden();
  }

  // Asked for on the pupil's account. The asker cannot approve it: it waits
  // for somebody else (A31), which the dev accounts have no second bursar for.
  await page.getByRole('link', { name: '← Fees' }).click();
  await chooseDemoTerm(page);
  await page.getByRole('link', { name: /^Ama Mensah/ }).first().click();
  const discounts = page.getByRole('region', { name: 'Discounts and scholarships' });
  await expect(discounts.getByRole('table').or(discounts.getByText(/^None\./))).toBeVisible();
  if ((await discounts.getByText('Demo bursary', { exact: true }).count()) === 0) {
    await discounts.getByRole('button', { name: 'Give a discount' }).click();
    const give = page.getByRole('dialog');
    await give.getByLabel('Scheme').selectOption({ label: 'Demo bursary (10% off)' });
    await give.getByLabel('From').selectOption({ index: 1 });
    await give.getByLabel('Why').fill('Hardship, agreed with the head');
    await give.getByRole('button', { name: 'Ask for approval' }).click();
    await expect(page.getByText(/is waiting for somebody else to approve it/)).toBeVisible();
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Fees' }).click();
  await page.getByRole('link', { name: 'Discounts' }).click();
  const waiting = page.getByRole('region', { name: 'Ama Mensah · Demo bursary' });
  await expect(waiting).toBeVisible();
  await expect(waiting.getByText(/you asked, so somebody else approves it/)).toBeVisible();
  await expect(waiting.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // Every account recomputed from its entries, every fingerprint from the one before.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Fees' }).click();
  await page.getByRole('link', { name: 'Reports' }).click();
  await page.getByRole('button', { name: 'Run the check' }).click();
  await expect(page.getByText(/Everything adds up/)).toBeVisible();
});
