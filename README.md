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

**Decisions in force:** NestJS · Prisma · PostgreSQL 17 · Paystack · limited Row-Level
Security on child-data tables. Still open: the SMS provider (D4) and chatbot retrieval (D6) —
both sit behind adapters and block nothing.

## Prerequisites

- Node.js 22+ (developed on 24)
- Docker Desktop

> **Port note.** This machine already runs a local **PostgreSQL 13** Windows service on
> 5432, which is left alone. Our Postgres 17 container publishes on **5433**. PG 13 could
> not run this schema in any case — `NULLS NOT DISTINCT` needs 15+, and the design also
> relies on exclusion constraints and generated columns.

## Getting started

```bash
cp .env.example .env      # then fill in real secrets for anything but local dev
npm install               # installs all workspaces
npm run dev:infra         # Postgres 17 + Redis 7 via docker compose
npm run prisma:generate
npm run dev:api           # http://localhost:3000
```

Verify it is up:

```bash
curl http://localhost:3000/healthz   # liveness — process is running
curl http://localhost:3000/readyz    # readiness — Postgres and Redis reachable
```

## Layout

```
backend/              NestJS API
  prisma/
    init/             SQL run once on first database creation (extensions, audit schema)
    schema.prisma     Prisma models; hand-written SQL lives in the same migrations
  src/
    common/           Error envelope (RFC 9457), filters, guards
    config/           Zod-validated environment — the API refuses to boot if it is wrong
    health/           /healthz and /readyz
    prisma/  redis/   Infrastructure clients
packages/shared/      DTOs, error codes and contracts imported by BOTH API and web client
frontend/             React + Vite (not yet scaffolded)
```

`packages/shared` must build before `backend`, because the backend imports its compiled
output. The `prebuild` script in `backend/package.json` handles this.

## Useful commands

| Command | Does |
|---|---|
| `npm run dev:infra` / `dev:infra:down` | Start / stop Postgres and Redis |
| `npm run dev:infra:reset` | **Destroys the database volume** and rebuilds it from scratch |
| `npm run dev:api` | API in watch mode |
| `npm run start:dev:pretty --workspace backend` | Same, piped through `pino-pretty` for readable logs |
| `npm run typecheck` | Type-check every workspace |
| `npm run prisma:migrate` | Create and apply a migration |
| `npm run db:seed` | Seed the permission catalogue and system roles |
| `npm run prisma:studio` | Browse the database |

### A note on logs

The API always writes **JSON to stdout**, in every environment. Prettifying is
left to the terminal, because pino's `transport` option runs its target in a
worker thread that silently drops buffered output when the process is
terminated — measured on this project as 0 bytes captured versus 4369 with raw
JSON. Losing logs at shutdown loses them exactly when a crash is being
diagnosed, so readability is applied by piping rather than in-process.

## Conventions that are not negotiable

These carry invariants the application layer is not allowed to be the only guard for:

- **Secrets never enter the repository.** `.env` is gitignored; production reads from a
  secrets manager. The API refuses to start in production if a development placeholder
  survives in a secret.
- **Prisma is reachable only from `*.repository.ts`.** Repository methods for sensitive
  models require an `AccessScope` argument and have no unscoped variant, so an unscoped
  query cannot be written by accident (API §4.2.2).
- **Constraints Prisma cannot express go in hand-written SQL in the same migration** —
  CHECK, partial and `NULLS NOT DISTINCT` unique indexes, `EXCLUDE`, triggers, partitions,
  generated columns, GRANTs — with tests asserting they exist.
- **A row the caller may not see returns 404, not 403.** A 403 confirms the row exists,
  which over enough requests enumerates real admission numbers.
- **Money is integer pesewas plus a currency.** No floating point anywhere near money.
- **Nothing is marked paid by a browser redirect.** Only a signature-verified webhook or
  our own server-side verify call moves money.
