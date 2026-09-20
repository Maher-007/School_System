/**
 * Prisma configuration.
 *
 * Replaces the `prisma` key in package.json, which Prisma deprecated and will
 * remove in version 7 — it warned on every single CLI invocation.
 *
 * This file lives at the repository root rather than in backend/, because that
 * is where the CLI is run from and therefore where `.env` is resolved. Running
 * Prisma from inside backend/ would leave DATABASE_URL undefined.
 */

// MUST come first. The moment a prisma.config.ts exists, Prisma stops loading
// .env by itself — it announces "Prisma config detected, skipping environment
// variable loading" and hands that responsibility here. Without this import,
// env("DATABASE_URL") in schema.prisma resolves to nothing and every CLI
// command fails schema validation.
import 'dotenv/config';

import path from 'node:path';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: path.join('backend', 'prisma', 'schema.prisma'),

  migrations: {
    // Seeds the permission catalogue and the five system roles. Idempotent:
    // it upserts definitions but never overwrites a grant a superadmin has
    // deliberately changed (see backend/prisma/seed.ts).
    seed: 'ts-node --compiler-options {"module":"CommonJS"} backend/prisma/seed.ts',
  },
});
