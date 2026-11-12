# Frontend

React + Vite + TypeScript, talking to the FastAPI backend in `../api`.

```
npm install
npm run dev          the school's website, http://localhost:5190 (needs the API running)
npm run dev:admin    the admin dashboard, http://localhost:5191
npm test             unit and component tests (Vitest), no server needed
npm run e2e          the real app in a real browser (Playwright), see below
npm run build        production builds: the website into dist/, the dashboard into dist-admin/
npm run gen:api      regenerate src/api/schema.d.ts after any API change
```

Port 5190 rather than Vite's usual 5173: another project on this machine serves 5173, and
the browser would reach it instead. The API's `CORS_ORIGINS` names 5190 and 5191 to match.

## Two apps: the school's website and the admin dashboard

Two apps at two addresses, each in its own folder:

```
src/      the school's website, for teachers, parents and pupils (index.html, src/main.tsx,
          src/router.tsx), and everything both apps use: components, the API client,
          signing in, the shell, and the pages everyone has (src/routing.tsx)
admin/    the admin dashboard, for superadmins and administrators (admin/index.html,
          admin/main.tsx, admin/router.tsx, admin/pages/), built by vite.admin.config.ts
```

The dashboard imports what it shares from `src/`; nothing in `src/` imports from `admin/`
(a test checks), so no administrator's page is shipped with the website.

Each app tells the API which it is (`src/portal.ts`) when signing in, renewing and signing
out. The API refuses an account at the app it does not belong to, before any code is asked
for, and gives each app its own refresh cookie: on one machine both are `localhost`, and
would otherwise share one session. In production, give each its own address (say
`www.` and `admin.`), set `VITE_SCHOOL_URL` and `VITE_ADMIN_URL` for the links between
them, and list both in the API's `CORS_ORIGINS`. The dashboard's page asks search engines
not to index it, and its address can be limited to the school's network.

In tests, `renderApp` renders the website and `renderAdmin` the dashboard.

## How it talks to the API

- **Typed end to end.** `src/api/schema.d.ts` is generated from the API's OpenAPI document,
  so every path, parameter and response field is checked by the compiler. Change an endpoint,
  run `npm run gen:api`, and `npm run typecheck` shows every screen the change affects.
- **One origin.** In development Vite forwards `/api` to the API on 3001, so the app and the
  API share an origin, exactly as they will behind one domain in production.
- **The access token lives in memory only**, never in localStorage, so script injected into
  the page cannot take it. The session is restored on load from the refresh cookie, which is
  HttpOnly and sent only to `/api/v1/auth`.
- **Renewal is one at a time.** The API treats a refresh token used twice as stolen, so
  requests failing together share a single refresh (`src/api/session.ts`).
- **Errors are shown as the API words them**, with the reference support can look up.

## What each role can do

- **Administrators** set the school up and run it: levels and their years (JHS 1, JHS 2…),
  academic years and terms, classes and who is in them, the subject catalogue, the subjects
  taught each term (teachers, pupils, marking), marking schemes, pupils, report cards
  (build, review, publish, sign off), grade changes (approving a teacher's request reissues
  the pupil's report card as a new version) and the list of accounts.
- **Superadmins** can do the same, plus grading scales (new scales and new versions), behind a
  fresh password check, and the fees: the price list, preparing a term's bills (a preview
  first, then issue), recording cash, cheque, bank and mobile-money payments with a printable
  receipt, voiding a wrong bill (after a fresh check), each pupil's ledger, and the reports —
  collections by class, who owes and for how long, and a check that the books add up.
  Discounts and scholarships too: schemes (a percentage or a fixed amount, on chosen fees),
  awards asked for on a pupil's account and approved by somebody else, after a fresh check;
  and payment plans that split a term's bills into dated parts. Refunds, credits and
  write-offs are asked for on a pupil's account and approved (and a refund paid out) by
  somebody else on the Approvals page; a bounced cheque is reversed, after a fresh check.
  Administrators can read bills and accounts, but not take money or change them.
- **Timetable** (administrators): rooms, each level's bell schedule (built as one day, copied to
  the days chosen), a subject's class, periods and room needs on its page, and the week itself:
  by class, teacher or room, lessons placed, moved, pinned and taken off, each checked with the
  server as it is chosen, so a clash is named before anything is written. Publishing makes a
  version teachers, pupils and parents then see.
- **Teachers** take registers and enter marks for the subjects they are assigned, see their own
  timetable, and say when they cannot teach. Once a
  subject's report cards are published its marks lock; a teacher can then request a change,
  with a reason, for an administrator to approve.
- **Parents** read their children's published report cards and fees (what each bill is for,
  what is owed, what was received), and a parent the school has marked "may pay online" (on
  the pupil's page) pays through the payment service's own checkout, by mobile money or
  card, and comes back to a page that waits for the school's server to confirm it.
  **Students** read their own fees and report cards.

**Everyone** has a Security page: two-factor sign-in with an authenticator app (scan a QR
code, confirm a code, save ten recovery codes), the browsers allowed to skip the code for 30
days, and signing out everywhere. Superadmins and admins must set it up within 14 days of
first signing in; after that only the Security page works until they do. Once it is on, a
sensitive action asks for a code, not the password.

A new term, start to finish: add the term (Years and terms) → offer its subjects (Subjects) →
on each subject, assign a teacher, add pupils (a whole class at once) and set its marking →
the teacher enters and submits marks → build, review and publish the report cards.

## Where things are

```
src/api/        the client, the session, the error type, the generated types
src/auth/       who is signed in; route guards (what the app OFFERS — the API enforces)
src/components/ the shared building blocks; the report card
src/pages/      one file per screen or group of screens, by role
e2e/            Playwright journeys
```

## End-to-end tests

They write to the database (a lesson, a register, a new `E2E-…` subject, a GH₵ 1.00 cash
payment and a GH₵ 2.00 cheque, reversed, each run; the demo class's Term 1 bills, a payment plan, a bursary scheme and a
waiting award the first time), so
run them against the LOCAL one. The dev superadmin and admin sign in with a code, which the
journeys work out from the published dev secret (`e2e/totp.ts`); give those accounts their
authenticator app once with `python -m app.dev_mfa enrol` (from `api/`, with
`SMS_DATABASE=local`).

```
..\scripts\start-backend-local.cmd
npm run e2e
```

Afterwards, `..\scripts\start-backend.cmd` puts the API back on Supabase.
