# School Management System

A management system for an institution running **Junior High, Senior High and University**
levels at once — JHS/SHS on terms, University on semesters, without either model being
hardcoded.

## Design documents

Read these before changing anything structural. They were agreed before code was written,
and the code is expected to follow them.

| Document | What it settles |
|---|---|
| [`01-database-schema.md`](01-database-schema.md) | 172 tables across 20 modules: terms vs semesters, the append-only fee ledger, the hash-chained audit log, DB-enforced scheduling invariants, parent/child data isolation |
| [`02-api-surface.md`](02-api-surface.md) | 445 endpoints: the error envelope, pagination, idempotency, rate limits, and the authorization contract every route obeys |
| [`03-addendum-schema.md`](03-addendum-schema.md) | Addendum 1 (Phase 0.1): sign-up for all five roles, approval gates, per-level configuration |

**Decisions in force:** FastAPI (Python) · PostgreSQL 17, hosted on Supabase · Prisma for
migrations only · React + Vite frontend · Paystack. Still open: the SMS provider (D4) and
chatbot retrieval (D6) — both sit behind adapters and block nothing.

## Prerequisites

- Python 3.14, with the virtual environment in `.venv` (`pip install -r api/requirements.txt`)
- Node.js 22+ (developed on 24) — for Prisma migrations and the frontend
- Docker Desktop — the local Postgres the test suites run against

> **Port note.** This machine already runs a local **PostgreSQL 13** Windows service on
> 5432, which is left alone. Our Postgres 17 container publishes on **5433**, bound to
> 127.0.0.1 only. PG 13 could not run this schema in any case — `NULLS NOT DISTINCT` needs
> 15+, and the design also relies on exclusion constraints and generated columns.

## Running it

```
scripts\start-backend.cmd          API on http://localhost:3001, docs at /docs (Supabase)
scripts\start-backend-local.cmd    the same against the local Docker database
scripts\stop-backend.cmd           stop it
scripts\start-frontend.cmd         the school's website on http://localhost:5190 (teachers, parents, pupils)
scripts\start-admin.cmd            the admin dashboard on http://localhost:5191 (administrators)
scripts\dev-code.cmd               the sign-in code for the dev superadmin and admin
```

The backend scripts are safe to run again: they restart the server. They print the
development accounts you can sign in with. Superadmins and admins need two-factor sign-in,
so the dev superadmin and admin also ask for a code: run `scripts\dev-code.cmd`, or add the
secret in `api/app/common/dev_accounts.py` to an authenticator app. Ticking "Don't ask on
this browser" skips it for 30 days. Each frontend runs in its own window; close the
window to stop it. See [frontend/README.md](frontend/README.md) for its tests.

The admin dashboard is a separate app from the school's website, at its own address.
Administrators sign in there; teachers, parents and pupils on the website. Each sign-in
page turns away an account that belongs on the other, and each keeps its own session, so
both can be open in one browser.

## Layout

```
api/                  The backend: FastAPI
  app/
    auth/             Sign-in, sessions, step-up, the permission dependency
    academic/  attendance/  results/  reports/  users/  me/
    common/           Error envelope (RFC 9457), rate limits, shared response types
    models/           SQLAlchemy models over the tables the migrations create
  tests/              pytest, against the local sms_test database only
backend/              The original NestJS API — no longer run
  prisma/
    schema.prisma     The schema; hand-written SQL lives in the same migrations
    migrations/       Applied with `npm run prisma:deploy`
    seed.ts           Permission catalogue and system roles
  test/               Its e2e suite, still useful: it exercises the database constraints
frontend/             React + Vite
packages/shared/      Error codes and contracts
scripts/              Start/stop, and setup-supabase.sh
```

## Useful commands

| Command | Does |
|---|---|
| `.venv\Scripts\python -m pytest api/tests` | The API's test suite (local `sms_test` only, by design) |
| `npm run prisma:deploy` | Apply migrations to `DATABASE_URL` |
| `npm run db:seed` | Seed the permission catalogue and system roles |
| `scripts/setup-supabase.sh` | Migrate, seed and lock down a Supabase project |
| `npx jest --runInBand` (in `backend/`) | The NestJS suite — needs `docker compose up -d postgres redis` |

## Conventions that are not negotiable

These carry invariants the application layer is not allowed to be the only guard for:

- **Secrets never enter the repository.** `.env` is gitignored; production reads from a
  secrets manager. The API refuses to start in production if a secret still holds a value
  published in `.env.example`, or if a development account can still sign in.
- **Every route declares its permission and access condition**, and every service function
  takes the resulting `AccessScope`. A test fails if a route is added without one. A route
  serving an administrator scoped to one level must say `narrows_scope=True` and filter by
  it; every other route serves institution-wide administrators only.
- **Constraints the ORM cannot express go in hand-written SQL in the same migration** —
  CHECK, partial and `NULLS NOT DISTINCT` unique indexes, `EXCLUDE`, triggers, Row Level
  Security — with tests asserting they exist.
- **A row the caller may not see returns 404, not 403.** A 403 confirms the row exists,
  which over enough requests enumerates real admission numbers.
- **Money is integer pesewas plus a currency.** No floating point anywhere near money.
- **The database keeps the books.** Ledger entries are append-only and hash-chained by a
  trigger; an issued bill, a recorded payment and a billed price cannot be edited, only
  answered with a new entry (a void, a refund, an adjustment).
- **Nothing is marked paid by a browser redirect.** Only a signature-verified webhook or
  our own server-side verify call moves money.

## Before this goes live

The API refuses to start in production while the first two are not done; the rest are on
whoever deploys it.

1. Generate every secret fresh (see `.env.example`) and set them in the environment.
2. Remove the development accounts, or change their passwords.
3. Serve it over HTTPS only (HSTS is sent automatically in production).
4. Set `CORS_ORIGINS` to the real frontend address — exact origins, no wildcard.
5. Running more than one API process? Move the rate-limit counters (and the record of
   used sign-in challenges) to a shared store (Redis): today each process keeps its own.
6. Keep `ENCRYPTION_KEY` safe and backed up: authenticator secrets are encrypted with it,
   and losing it means everyone with two-factor sign-in has to set it up again.
7. To take payments online: set `PAYSTACK_SECRET_KEY` (live key), `PUBLIC_APP_URL` (the
   real address) and, if parents may lack an email, `PAYMENT_EMAIL_DOMAIN`. In the Paystack
   dashboard, set the webhook URL to `<PUBLIC_APP_URL>/api/v1/webhooks/paystack`. Schedule
   `python -m app.finance.sweep` (from `api/`) every five minutes: it settles any payment
   whose webhook was lost.
