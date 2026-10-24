-- Row Level Security on every table: a second lock behind the revoked grants.
--
-- WHY. On Supabase the `public` schema is served over HTTP by PostgREST to
-- the `anon` and `authenticated` roles. scripts/setup-supabase.sh revokes
-- every privilege those roles hold, which is the first lock. This is the
-- second: with RLS on and NO policies, those roles can read no row even if a
-- grant ever comes back — re-added by a dashboard click, a future migration,
-- or Supabase's own default privileges on a new table.
--
-- WHY IT DOES NOT AFFECT THE APPLICATION. The API connects as the role that
-- owns these tables (`postgres` on Supabase, `sms` locally). A table's owner
-- is not subject to its RLS unless FORCE is set, and FORCE is deliberately
-- not set here. On Supabase `postgres` also holds BYPASSRLS.
--
-- A NEW TABLE MUST DO THE SAME. api/tests/test_schema_mapping.py fails while
-- any table in `public` has RLS off.

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.relname);
  END LOOP;
END
$$;
