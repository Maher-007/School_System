-- Runs once, on first creation of the Postgres data volume.
-- These extensions are assumed throughout the schema (01-database-schema.md §2).
--
-- Creating them here rather than in a Prisma migration means the database is
-- ready before any migration runs, and `docker compose down -v` reliably
-- rebuilds a correct database from scratch.

-- Hashing (digest, gen_random_bytes) for the audit and ledger hash chains.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Case-insensitive text, used for email and username columns.
CREATE EXTENSION IF NOT EXISTS citext;

-- Required for exclusion constraints that mix equality with range overlap,
-- e.g. (teacher_user_id WITH =, sitting WITH &&). Without this, the whole
-- scheduling-invariant design in schema §3.4 cannot be expressed.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Trigram indexes for fuzzy name search on students, staff and applicants.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Vector similarity for chatbot retrieval (decision D6, still open).
-- Present so the option costs nothing later; nothing depends on it yet.
CREATE EXTENSION IF NOT EXISTS vector;

-- The audit log lives in its own schema so the runtime role can be granted
-- INSERT and SELECT only, and never UPDATE or DELETE (schema §3.3).
CREATE SCHEMA IF NOT EXISTS audit;
