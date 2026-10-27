-- ─────────────────────────────────────────────────────────────────────────────
-- Fees, stage 2 of schema §19: discounts, scholarships and instalment plans
--
-- A scheme says what a discount is worth; an award gives it to one pupil for
-- a run of terms, asked for by one person and approved by another (A31). Bills
-- prepared while an award is approved carry it, line by line, stacking with
-- other awards up to the line (A30). A plan splits a bill into dated parts.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "discount_kind" AS ENUM ('DISCOUNT', 'SCHOLARSHIP', 'BURSARY', 'SIBLING', 'STAFF_CHILD', 'WAIVER');

-- CreateEnum
CREATE TYPE "calc_method" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "award_status" AS ENUM ('PENDING', 'APPROVED', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "discount_schemes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "discount_kind" NOT NULL,
    "calc_method" "calc_method" NOT NULL,
    "percent_bp" INTEGER,
    "fixed_amount_minor" BIGINT,
    "max_amount_minor" BIGINT,
    "currency" CHAR(3) NOT NULL DEFAULT 'GHS',
    "sponsor_name" TEXT,
    "requires_approval" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,

    CONSTRAINT "discount_schemes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discount_scheme_categories" (
    "discount_scheme_id" UUID NOT NULL,
    "fee_category_id" UUID NOT NULL,

    CONSTRAINT "discount_scheme_categories_pkey" PRIMARY KEY ("discount_scheme_id","fee_category_id")
);

-- CreateTable
CREATE TABLE "student_discount_awards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "discount_scheme_id" UUID NOT NULL,
    "valid_from_period_id" UUID NOT NULL,
    "valid_to_period_id" UUID,
    "override_percent_bp" INTEGER,
    "override_amount_minor" BIGINT,
    "reason" TEXT NOT NULL,
    "status" "award_status" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,

    CONSTRAINT "student_discount_awards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_line_discounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invoice_line_id" UUID NOT NULL,
    "student_discount_award_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,

    CONSTRAINT "invoice_line_discounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instalment_plan_templates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "name" TEXT NOT NULL,
    "level_id" UUID,
    "splits" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,

    CONSTRAINT "instalment_plan_templates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "student_discount_awards_student_id_status_idx" ON "student_discount_awards"("student_id", "status");

-- CreateIndex
CREATE INDEX "invoice_line_discounts_student_discount_award_id_idx" ON "invoice_line_discounts"("student_discount_award_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_line_discounts_invoice_line_id_student_discount_awa_key" ON "invoice_line_discounts"("invoice_line_id", "student_discount_award_id");

-- AddForeignKey
ALTER TABLE "discount_schemes" ADD CONSTRAINT "discount_schemes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "discount_scheme_categories" ADD CONSTRAINT "discount_scheme_categories_discount_scheme_id_fkey" FOREIGN KEY ("discount_scheme_id") REFERENCES "discount_schemes"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "discount_scheme_categories" ADD CONSTRAINT "discount_scheme_categories_fee_category_id_fkey" FOREIGN KEY ("fee_category_id") REFERENCES "fee_categories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_discount_scheme_id_fkey" FOREIGN KEY ("discount_scheme_id") REFERENCES "discount_schemes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_valid_from_period_id_fkey" FOREIGN KEY ("valid_from_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_valid_to_period_id_fkey" FOREIGN KEY ("valid_to_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "student_discount_awards" ADD CONSTRAINT "student_discount_awards_revoked_by_fkey" FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_line_discounts" ADD CONSTRAINT "invoice_line_discounts_invoice_line_id_fkey" FOREIGN KEY ("invoice_line_id") REFERENCES "invoice_lines"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_line_discounts" ADD CONSTRAINT "invoice_line_discounts_student_discount_award_id_fkey" FOREIGN KEY ("student_discount_award_id") REFERENCES "student_discount_awards"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "instalment_plan_templates" ADD CONSTRAINT "instalment_plan_templates_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "instalment_plan_templates" ADD CONSTRAINT "instalment_plan_templates_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "discount_schemes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "discount_scheme_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "student_discount_awards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_line_discounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "instalment_plan_templates" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules the tables above must keep (schema §19, A30, A31)
-- ═════════════════════════════════════════════════════════════════════════════

-- ── Schemes ──────────────────────────────────────────────────────────────────

-- A percentage or a fixed amount, never both, never neither; and sensible.
ALTER TABLE "discount_schemes" ADD CONSTRAINT discount_schemes_value CHECK (
  (calc_method = 'PERCENT') = (percent_bp IS NOT NULL)
  AND (calc_method = 'FIXED') = (fixed_amount_minor IS NOT NULL)
  AND (percent_bp IS NULL OR percent_bp BETWEEN 1 AND 10000)
  AND (fixed_amount_minor IS NULL OR fixed_amount_minor > 0)
  AND (max_amount_minor IS NULL OR max_amount_minor > 0)
);
ALTER TABLE "discount_schemes" ADD CONSTRAINT discount_schemes_currency_code CHECK (currency ~ '^[A-Z]{3}$');

-- What a scheme is worth never changes: every award was approved for that
-- value, and changing it would change their bills without anyone approving.
-- A different value is a new scheme. Its name and whether it is offered may change.
CREATE OR REPLACE FUNCTION discount_scheme_value_is_fixed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.kind, NEW.calc_method, NEW.percent_bp, NEW.fixed_amount_minor, NEW.max_amount_minor, NEW.currency)
     IS DISTINCT FROM
     (OLD.kind, OLD.calc_method, OLD.percent_bp, OLD.fixed_amount_minor, OLD.max_amount_minor, OLD.currency) THEN
    RAISE EXCEPTION 'What a discount scheme is worth cannot change. Make a new scheme instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER discount_schemes_value_fixed
  BEFORE UPDATE ON "discount_schemes"
  FOR EACH ROW EXECUTE FUNCTION discount_scheme_value_is_fixed();

-- Nor what it covers, once anyone holds it.
CREATE OR REPLACE FUNCTION discount_scheme_categories_fixed_once_awarded()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_scheme uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.discount_scheme_id ELSE NEW.discount_scheme_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM student_discount_awards WHERE discount_scheme_id = v_scheme) THEN
    RAISE EXCEPTION 'This scheme has been awarded, so what it covers cannot change. Make a new scheme instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER discount_scheme_categories_fixed
  BEFORE INSERT OR UPDATE OR DELETE ON "discount_scheme_categories"
  FOR EACH ROW EXECUTE FUNCTION discount_scheme_categories_fixed_once_awarded();

-- ── Awards: two people (A31) ─────────────────────────────────────────────────

ALTER TABLE "student_discount_awards" ADD CONSTRAINT student_discount_awards_two_people
  CHECK (approved_by IS NULL OR approved_by <> requested_by);
ALTER TABLE "student_discount_awards" ADD CONSTRAINT student_discount_awards_override CHECK (
  (override_percent_bp IS NULL OR override_percent_bp BETWEEN 1 AND 10000)
  AND (override_amount_minor IS NULL OR override_amount_minor > 0)
  AND NOT (override_percent_bp IS NOT NULL AND override_amount_minor IS NOT NULL)
);
ALTER TABLE "student_discount_awards" ADD CONSTRAINT student_discount_awards_has_reason
  CHECK (length(btrim(reason)) >= 3);
ALTER TABLE "student_discount_awards" ADD CONSTRAINT student_discount_awards_approved_is_complete
  CHECK (status NOT IN ('APPROVED', 'EXPIRED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE "student_discount_awards" ADD CONSTRAINT student_discount_awards_revoked_is_complete
  CHECK (status <> 'REVOKED' OR (revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND revoke_reason IS NOT NULL));

-- What was asked for is what gets approved: the award's terms never change,
-- and its status only moves forward. An award is never deleted; bills quote it.
--
--   PENDING  -> APPROVED | REVOKED (turned down)
--   APPROVED -> REVOKED | EXPIRED
CREATE OR REPLACE FUNCTION student_discount_award_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A discount award is never deleted. Revoke it instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.student_id, NEW.discount_scheme_id, NEW.valid_from_period_id, NEW.valid_to_period_id,
      NEW.override_percent_bp, NEW.override_amount_minor, NEW.reason, NEW.requested_by)
     IS DISTINCT FROM
     (OLD.student_id, OLD.discount_scheme_id, OLD.valid_from_period_id, OLD.valid_to_period_id,
      OLD.override_percent_bp, OLD.override_amount_minor, OLD.reason, OLD.requested_by) THEN
    RAISE EXCEPTION 'The terms of a discount award cannot change. Revoke it and ask for a new one.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REVOKED'))
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('REVOKED', 'EXPIRED'))
  ) THEN
    RAISE EXCEPTION 'A discount award cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.approved_by IS NOT NULL AND (NEW.approved_by, NEW.approved_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at) THEN
    RAISE EXCEPTION 'Who approved a discount award, and when, cannot change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER student_discount_awards_rules
  BEFORE UPDATE OR DELETE ON "student_discount_awards"
  FOR EACH ROW EXECUTE FUNCTION student_discount_award_rules();

-- ── What each award took off each line ───────────────────────────────────────

ALTER TABLE "invoice_line_discounts" ADD CONSTRAINT invoice_line_discounts_amount_positive
  CHECK (amount_minor > 0);

-- Written with the bill while it is a draft, and only from an approved award
-- that belongs to the bill's pupil. After issue, part of the bill like its lines.
CREATE OR REPLACE FUNCTION invoice_line_discount_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_line_id uuid;
  v_invoice invoices;
  v_award   student_discount_awards;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_line_id := OLD.invoice_line_id;
  ELSE
    v_line_id := NEW.invoice_line_id;
  END IF;
  SELECT i.* INTO v_invoice FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE l.id = v_line_id;
  -- Null: the line and its bill are going in this same statement (a draft).
  IF v_invoice.id IS NOT NULL AND v_invoice.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'This invoice has been issued, so its discounts cannot change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  SELECT * INTO v_award FROM student_discount_awards WHERE id = NEW.student_discount_award_id;
  IF v_award.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Only an approved discount award can go on a bill'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_invoice.id IS NOT NULL AND v_award.student_id <> v_invoice.student_id THEN
    RAISE EXCEPTION 'That discount award belongs to another pupil'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invoice_line_discounts_rules
  BEFORE INSERT OR UPDATE OR DELETE ON "invoice_line_discounts"
  FOR EACH ROW EXECUTE FUNCTION invoice_line_discount_rules();

-- A line's discount is exactly what its awards took off, checked at commit
-- so the line and its discounts can be written one after the other.
CREATE OR REPLACE FUNCTION assert_line_discount_total()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_line_id uuid;
  v_line    invoice_lines;
  v_sum     bigint;
BEGIN
  IF TG_TABLE_NAME = 'invoice_lines' THEN
    v_line_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_line_id := OLD.invoice_line_id;
  ELSE
    v_line_id := NEW.invoice_line_id;
  END IF;
  SELECT * INTO v_line FROM invoice_lines WHERE id = v_line_id;
  IF v_line.id IS NULL THEN
    RETURN NULL;  -- the line itself went (a replaced draft)
  END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO v_sum FROM invoice_line_discounts WHERE invoice_line_id = v_line.id;
  IF v_sum <> v_line.discount_minor THEN
    RAISE EXCEPTION 'The discounts on line "%" come to %, not its discount of %',
      v_line.description, v_sum, v_line.discount_minor
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER invoice_lines_discount_total
  AFTER INSERT OR UPDATE ON "invoice_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_line_discount_total();

CREATE CONSTRAINT TRIGGER invoice_line_discounts_total
  AFTER INSERT OR UPDATE OR DELETE ON "invoice_line_discounts"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_line_discount_total();

-- ── Instalment plans ─────────────────────────────────────────────────────────

-- [{percentBp, dueOffsetDays}, ...]: one to twelve parts, whole basis points
-- adding up to 10000, each due on a later day than the one before.
CREATE OR REPLACE FUNCTION instalment_splits_are_valid(p_splits jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_split  jsonb;
  v_total  integer := 0;
  v_count  integer := 0;
  v_last   integer := -1;
  v_offset integer;
BEGIN
  IF jsonb_typeof(p_splits) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  FOR v_split IN SELECT value FROM jsonb_array_elements(p_splits) LOOP
    IF coalesce(v_split->>'percentBp', '') !~ '^[0-9]{1,5}$'
       OR coalesce(v_split->>'dueOffsetDays', '') !~ '^[0-9]{1,4}$' THEN
      RETURN false;
    END IF;
    v_offset := (v_split->>'dueOffsetDays')::integer;
    IF (v_split->>'percentBp')::integer < 1 OR v_offset <= v_last THEN
      RETURN false;
    END IF;
    v_total := v_total + (v_split->>'percentBp')::integer;
    v_last := v_offset;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count BETWEEN 1 AND 12 AND v_total = 10000;
END;
$$;

ALTER TABLE "instalment_plan_templates" ADD CONSTRAINT instalment_plan_templates_splits
  CHECK (instalment_splits_are_valid(splits));
