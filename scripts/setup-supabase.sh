#!/usr/bin/env bash
#
# Point this project at a Supabase database.
#
# Runs the migrations, seeds the permission matrix, rebuilds the demo term,
# and — most importantly — CLOSES THE PUBLIC REST API that Supabase opens by
# default. See the note on that below; it is the reason this script exists
# rather than a one-line `prisma migrate deploy`.
#
#   bash scripts/setup-supabase.sh
#
# Reads SUPABASE_DATABASE_URL from .env. Never takes the URL as an argument,
# so the password does not end up in shell history.

set -euo pipefail

cd "$(dirname "$0")/.."

# ── Read the target, and refuse to run against the wrong thing ──────────────

if [ ! -f .env ]; then
  echo "No .env at the repository root." >&2
  exit 1
fi

SUPABASE_URL="$(grep -E '^SUPABASE_DATABASE_URL=' .env | cut -d= -f2- | tr -d '"' | tr -d '\r' || true)"

if [ -z "$SUPABASE_URL" ]; then
  cat >&2 <<'MSG'
SUPABASE_DATABASE_URL is not set in .env.

Add a line like:
  SUPABASE_DATABASE_URL=postgresql://postgres:PASSWORD@db.xxxx.supabase.co:5432/postgres

Get it from your Supabase project: Connect -> Direct connection.
MSG
  exit 1
fi

case "$SUPABASE_URL" in
  *supabase.co*|*supabase.com*) ;;
  *)
    # A guard, not a formality. This script drops privileges and rewrites a
    # whole schema; pointing it at the local dev database by a copy-paste slip
    # would be a bad afternoon.
    echo "SUPABASE_DATABASE_URL does not look like a Supabase host. Refusing." >&2
    exit 1
    ;;
esac

HOST="$(printf '%s' "$SUPABASE_URL" | sed -E 's|.*@([^:/]+).*|\1|')"
echo "Target: $HOST"
echo

# ── How we run psql ─────────────────────────────────────────────────────────
#
# psql is not always on PATH on Windows, but the local Postgres container has
# it and can reach the internet. Preferring the local binary when present and
# falling back to the container means this works either way, without asking
# anyone to install the Postgres client tools.

if command -v psql >/dev/null 2>&1; then
  run_psql() { psql "$@"; }
  echo "Using psql from PATH."
elif docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^sms-postgres$'; then
  run_psql() { docker exec -i sms-postgres psql "$@"; }
  echo "psql is not on PATH; using the sms-postgres container instead."
else
  echo "Neither psql nor the sms-postgres container is available." >&2
  echo "Start the container with: docker compose up -d" >&2
  exit 1
fi
echo

# ── 1. Reachable? ───────────────────────────────────────────────────────────

echo "1. Checking the connection…"
if ! run_psql "$SUPABASE_URL" -tAc 'SELECT version();' >/dev/null 2>&1; then
  echo "   Could not connect." >&2
  echo "   Check the password, and that the project has finished provisioning." >&2
  exit 1
fi
run_psql "$SUPABASE_URL" -tAc "SELECT '   ' || split_part(version(), ' on ', 1);"
echo

# ── 2. Extensions ───────────────────────────────────────────────────────────
#
# All four are available on Supabase, but none is installed by default in a
# fresh project. The migrations create them too; doing it here first means a
# missing one fails with this message rather than midway through a migration.

echo "2. Installing extensions…"
run_psql "$SUPABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE EXTENSION IF NOT EXISTS btree_gist;   -- exclusion constraints (§3.4)
CREATE EXTENSION IF NOT EXISTS citext;       -- case-insensitive email/username
CREATE EXTENSION IF NOT EXISTS pg_trgm;      -- fuzzy name search
CREATE EXTENSION IF NOT EXISTS pgcrypto;     -- gen_random_uuid()
SQL
run_psql "$SUPABASE_URL" -tAc \
  "SELECT '   ' || string_agg(extname, ', ' ORDER BY extname)
     FROM pg_extension
    WHERE extname IN ('btree_gist','citext','pg_trgm','pgcrypto');"
echo

# ── 2b. Close the door BEFORE building the house ────────────────────────────
#
# Supabase's default privileges grant every NEW table in `public` to `anon`
# and `authenticated` automatically. Revoking those defaults first means the
# tables the migrations are about to create are never exposed, not even for
# the seconds between creation and the table-level revoke in step 5.

echo "2b. Revoking default grants before any table exists…"
run_psql "$SUPABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
SQL
echo "   new tables will not be granted to anon/authenticated"
echo

# ── 3. Migrations ───────────────────────────────────────────────────────────

echo "3. Applying migrations…"
DATABASE_URL="$SUPABASE_URL" npx prisma migrate deploy 2>&1 | sed 's/^/   /'
echo

# ── 4. Seed the permission matrix ───────────────────────────────────────────

echo "4. Seeding roles and permissions…"
DATABASE_URL="$SUPABASE_URL" npx prisma db seed 2>&1 | sed 's/^/   /'
echo

# ── 5. CLOSE THE PUBLIC REST API ────────────────────────────────────────────
#
# THIS IS THE STEP THAT MATTERS.
#
# Supabase publishes every table in the `public` schema through PostgREST,
# readable with the ANON KEY — which is public by design and shipped to
# browsers. This project has no row-level security: the decision (D5) was that
# our own API does authorization, which is correct when nothing but our API can
# reach the database. On Supabase that assumption stops holding.
#
# Left alone, `students`, `student_guardians`, `marks` and `report_cards`
# would be readable by anyone who found the anon key. This system holds
# minors' data.
#
# We do not use PostgREST at all — the application connects as the Postgres
# role — so revoking these breaks nothing. The Table Editor still works,
# because the dashboard connects as `postgres`, not as `anon`.

echo "5. Closing the public REST API…"
run_psql "$SUPABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
REVOKE ALL ON SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;

-- And for tables created later, by a future migration.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
SQL
echo "   anon and authenticated revoked from schema public"
echo

# ── 6. Prove it ─────────────────────────────────────────────────────────────
#
# Asserted rather than assumed: the whole point of step 5 is a thing that is
# invisible when it silently fails.

echo "6. Verifying the lockdown…"
LEAKS="$(run_psql "$SUPABASE_URL" -tAc "
  SELECT count(*)
    FROM information_schema.role_table_grants
   WHERE table_schema = 'public'
     AND grantee IN ('anon', 'authenticated');")"

if [ "$LEAKS" != "0" ]; then
  echo "   STILL EXPOSED: $LEAKS grants remain to anon/authenticated." >&2
  run_psql "$SUPABASE_URL" -c "
    SELECT grantee, table_name, privilege_type
      FROM information_schema.role_table_grants
     WHERE table_schema='public' AND grantee IN ('anon','authenticated')
     LIMIT 20;" >&2
  exit 1
fi
echo "   0 grants to anon/authenticated — the REST API is closed"

# The second lock (migration 20261024090000): RLS on, no policies, so even a
# grant that comes back later reads nothing.
NO_RLS="$(run_psql "$SUPABASE_URL" -tAc "
  SELECT count(*)
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity;")"
if [ "$NO_RLS" != "0" ]; then
  echo "   $NO_RLS tables have row level security OFF." >&2
  exit 1
fi
echo "   row level security on for every table"

TABLES="$(run_psql "$SUPABASE_URL" -tAc \
  "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations';")"
PERMS="$(run_psql "$SUPABASE_URL" -tAc "SELECT count(*) FROM permissions;")"
GRANTS="$(run_psql "$SUPABASE_URL" -tAc "SELECT count(*) FROM role_permissions;")"
echo "   $TABLES tables · $PERMS permissions · $GRANTS role grants"
echo

cat <<MSG
Done.

To point the application at Supabase, set in .env:

  DATABASE_URL=<the same value as SUPABASE_DATABASE_URL>

ASYNCPG AND THE POOLER: if you use the pooled connection string (port 6543)
rather than the direct one (port 5432), asyncpg must be told not to use
prepared statements — Supabase's transaction-mode pooler does not support
them, and the failure is an obscure error on the second query, not the first.
The direct connection on 5432 has no such limit. Tell me which you are using
and I will set it.

NEXT: create the dev accounts and demo term on the new database with

  npx ts-node --compiler-options {"module":"CommonJS"} backend/prisma/dev-accounts.ts
  npx ts-node --compiler-options {"module":"CommonJS"} backend/prisma/dev-demo.ts

both of which read DATABASE_URL.
MSG
