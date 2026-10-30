-- ─────────────────────────────────────────────────────────────────────────────
-- Class timetable, stage T2 of schema §11: generation runs. The generator
-- writes a proposal and touches nothing live; a person applies it, in full or
-- in part, or discards it.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "generation_scope" AS ENUM ('FULL', 'CLASS_GROUPS', 'TEACHERS', 'OFFERINGS');

-- CreateEnum
CREATE TYPE "generation_status" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'APPLIED', 'DISCARDED');

-- CreateTable
CREATE TABLE "timetable_generation_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "timetable_id" UUID NOT NULL,
    "scope" "generation_scope" NOT NULL,
    "scope_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "status" "generation_status" NOT NULL DEFAULT 'QUEUED',
    "parameters" JSONB NOT NULL DEFAULT '{}',
    "proposal" JSONB,
    "unplaced" JSONB,
    "warnings" JSONB,
    "metrics" JSONB,
    "requested_by" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "applied_at" TIMESTAMPTZ(6),
    "applied_by" UUID,
    "applies_from" DATE,
    "error" TEXT,

    CONSTRAINT "timetable_generation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "timetable_generation_runs_timetable_id_created_at_idx" ON "timetable_generation_runs"("timetable_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "timetable_entries" ADD CONSTRAINT "timetable_entries_generation_run_id_fkey" FOREIGN KEY ("generation_run_id") REFERENCES "timetable_generation_runs"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_generation_runs" ADD CONSTRAINT "timetable_generation_runs_timetable_id_fkey" FOREIGN KEY ("timetable_id") REFERENCES "timetables"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_generation_runs" ADD CONSTRAINT "timetable_generation_runs_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "timetable_generation_runs" ADD CONSTRAINT "timetable_generation_runs_applied_by_fkey" FOREIGN KEY ("applied_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "timetable_generation_runs" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules (schema §11)
-- ═════════════════════════════════════════════════════════════════════════════

ALTER TABLE "timetable_generation_runs" ADD CONSTRAINT timetable_generation_runs_scope CHECK (
  scope_ids IS NOT NULL AND (scope = 'FULL') = (cardinality(scope_ids) = 0)
);
ALTER TABLE "timetable_generation_runs" ADD CONSTRAINT timetable_generation_runs_applied_is_complete
  CHECK (status <> 'APPLIED' OR (applied_at IS NOT NULL AND applied_by IS NOT NULL));

-- One run at a time for a timetable: two at once would each be made without
-- the other, and only one could ever be applied.
CREATE UNIQUE INDEX timetable_generation_runs_one_active
  ON "timetable_generation_runs" (timetable_id) WHERE status IN ('QUEUED', 'RUNNING');

-- A run only moves forward, and what it proposed is never rewritten once it
-- has finished: what was applied is what was reviewed.
--
--   QUEUED -> RUNNING | FAILED
--   RUNNING -> SUCCEEDED | PARTIAL | FAILED
--   SUCCEEDED | PARTIAL -> APPLIED | DISCARDED
CREATE OR REPLACE FUNCTION timetable_generation_run_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A generation run is kept: what was proposed, and what became of it'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.timetable_id, NEW.scope, NEW.scope_ids, NEW.parameters, NEW.requested_by)
     IS DISTINCT FROM (OLD.timetable_id, OLD.scope, OLD.scope_ids, OLD.parameters, OLD.requested_by) THEN
    RAISE EXCEPTION 'What a generation run was asked for cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status NOT IN ('QUEUED', 'RUNNING')
     AND (NEW.proposal, NEW.unplaced, NEW.warnings, NEW.metrics)
         IS DISTINCT FROM (OLD.proposal, OLD.unplaced, OLD.warnings, OLD.metrics) THEN
    RAISE EXCEPTION 'A finished proposal cannot be rewritten' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'QUEUED' AND NEW.status IN ('RUNNING', 'FAILED'))
    OR (OLD.status = 'RUNNING' AND NEW.status IN ('SUCCEEDED', 'PARTIAL', 'FAILED'))
    OR (OLD.status IN ('SUCCEEDED', 'PARTIAL') AND NEW.status IN ('APPLIED', 'DISCARDED'))
  ) THEN
    RAISE EXCEPTION 'A generation run cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER timetable_generation_runs_rules
  BEFORE UPDATE OR DELETE ON "timetable_generation_runs"
  FOR EACH ROW EXECUTE FUNCTION timetable_generation_run_rules();
