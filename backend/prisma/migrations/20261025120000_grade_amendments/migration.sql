-- ─────────────────────────────────────────────────────────────────────────────
-- Grade amendments: changing a mark after its report card is published
-- (01-database-schema.md §13 grade_amendments; 02-api-surface.md §14)
--
-- Publication locks three things, by trigger: the mark, the course result it
-- feeds, and the report card that quotes both. An amendment is the one way
-- through, and these triggers let it through ONLY for an amendment that is
-- APPROVED and matches the change being made exactly. The application names
-- the amendment for its transaction with
--
--     SELECT set_config('sms.grade_amendment_id', '<id>', true);
--
-- so a stray UPDATE from psql, a script or a bug still meets the locks.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "amendment_status" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'APPLIED');

-- AlterTable
ALTER TABLE "mark_revisions" ADD COLUMN     "grade_amendment_id" UUID;

-- CreateTable
CREATE TABLE "grade_amendments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "course_result_id" UUID NOT NULL,
    "report_card_id" UUID NOT NULL,
    "assessment_component_id" UUID NOT NULL,
    "old_raw_score" DECIMAL(6,2),
    "new_raw_score" DECIMAL(6,2),
    "old_special_code" "mark_special_code",
    "new_special_code" "mark_special_code",
    "old_total" DECIMAL(5,2),
    "new_total" DECIMAL(5,2),
    "old_grade_label" TEXT,
    "new_grade_label" TEXT,
    "reason" TEXT NOT NULL,
    "status" "amendment_status" NOT NULL DEFAULT 'REQUESTED',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "applied_at" TIMESTAMPTZ(6),
    "report_card_version" INTEGER,

    CONSTRAINT "grade_amendments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "grade_amendments_status_created_at_idx" ON "grade_amendments"("status", "created_at");

-- CreateIndex
CREATE INDEX "grade_amendments_course_result_id_idx" ON "grade_amendments"("course_result_id");

-- AddForeignKey
ALTER TABLE "mark_revisions" ADD CONSTRAINT "mark_revisions_grade_amendment_id_fkey" FOREIGN KEY ("grade_amendment_id") REFERENCES "grade_amendments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_course_result_id_fkey" FOREIGN KEY ("course_result_id") REFERENCES "course_results"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_report_card_id_fkey" FOREIGN KEY ("report_card_id") REFERENCES "report_cards"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_assessment_component_id_fkey" FOREIGN KEY ("assessment_component_id") REFERENCES "assessment_components"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "grade_amendments" ADD CONSTRAINT "grade_amendments_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ── The amendment itself ─────────────────────────────────────────────────────

-- TWO DIFFERENT PEOPLE. Whoever asked for a change cannot also approve it, or
-- turn it down: a grade that one person can restate alone is not a record.
ALTER TABLE "grade_amendments" ADD CONSTRAINT grade_amendments_two_people
  CHECK ((approved_by IS NULL OR approved_by <> requested_by)
         AND (rejected_by IS NULL OR rejected_by <> requested_by));

-- A new score OR a code such as ABSENT, as for any mark.
ALTER TABLE "grade_amendments" ADD CONSTRAINT grade_amendments_one_new_value
  CHECK ((new_raw_score IS NOT NULL) <> (new_special_code IS NOT NULL));

ALTER TABLE "grade_amendments" ADD CONSTRAINT grade_amendments_score_not_negative
  CHECK (new_raw_score IS NULL OR new_raw_score >= 0);

-- "Why" is the first question a parent asks of a changed grade.
ALTER TABLE "grade_amendments" ADD CONSTRAINT grade_amendments_has_reason
  CHECK (length(btrim(reason)) >= 3);

ALTER TABLE "grade_amendments" ADD CONSTRAINT grade_amendments_decision_recorded
  CHECK ((status NOT IN ('APPROVED', 'APPLIED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
         AND (status <> 'REJECTED'
              OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND rejection_reason IS NOT NULL))
         AND (status <> 'APPLIED' OR (applied_at IS NOT NULL AND report_card_version IS NOT NULL)));

-- One open request per mark: two pending changes to the same mark would race
-- each other into the reissued card.
CREATE UNIQUE INDEX grade_amendments_one_open_per_mark
  ON "grade_amendments" (course_result_id, assessment_component_id)
  WHERE status IN ('REQUESTED', 'APPROVED');

-- Forward only, and what was asked for is never edited afterwards: a request
-- changed after approval would mean the approver approved something else.
CREATE OR REPLACE FUNCTION assert_amendment_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A grade amendment is part of the record and cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status IN ('REJECTED', 'APPLIED') THEN
    RAISE EXCEPTION 'This grade amendment has been decided and cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.course_result_id, NEW.report_card_id, NEW.assessment_component_id,
      NEW.new_raw_score, NEW.new_special_code, NEW.reason, NEW.requested_by)
     IS DISTINCT FROM
     (OLD.course_result_id, OLD.report_card_id, OLD.assessment_component_id,
      OLD.new_raw_score, OLD.new_special_code, OLD.reason, OLD.requested_by) THEN
    RAISE EXCEPTION 'What was requested cannot be edited. Turn it down and request the change again.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((OLD.status = 'REQUESTED' AND NEW.status IN ('REQUESTED', 'APPROVED', 'REJECTED'))
          OR (OLD.status = 'APPROVED' AND NEW.status IN ('APPROVED', 'APPLIED'))) THEN
    RAISE EXCEPTION 'A grade amendment cannot move from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER grade_amendments_transitions
  BEFORE UPDATE OR DELETE ON "grade_amendments"
  FOR EACH ROW EXECUTE FUNCTION assert_amendment_transition();

-- ── The key through the publication locks ───────────────────────────────────

-- The APPROVED amendment this transaction names, or a row of NULLs.
CREATE OR REPLACE FUNCTION current_grade_amendment()
RETURNS grade_amendments
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  v_id  uuid;
  v_row grade_amendments;
BEGIN
  BEGIN
    v_id := nullif(current_setting('sms.grade_amendment_id', true), '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN v_row;
  END;
  IF v_id IS NOT NULL THEN
    SELECT * INTO v_row FROM grade_amendments WHERE id = v_id AND status = 'APPROVED';
  END IF;
  RETURN v_row;
END;
$$;

-- Marks: as before, with one change. A LOCKED result's mark may change when
-- an approved amendment names that result, that component, and exactly the
-- new value being written. Anything else is still refused.
CREATE OR REPLACE FUNCTION assert_mark_is_consistent()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_enrol_offering uuid;
  v_enrol_status   course_enrollment_status;
  v_scheme_id      uuid;
  v_scale_id       uuid;
  v_component_scheme uuid;
  v_max_raw        numeric(6,2);
  v_component_code text;
  v_result_id      uuid;
  v_result_status  result_status;
  v_amendment      grade_amendments;
BEGIN
  SELECT ce.course_offering_id, ce.status
    INTO v_enrol_offering, v_enrol_status
    FROM course_enrollments ce WHERE ce.id = NEW.course_enrollment_id;

  IF v_enrol_offering IS DISTINCT FROM NEW.course_offering_id THEN
    RAISE EXCEPTION
      'This mark names offering %, but the enrollment belongs to offering %',
      NEW.course_offering_id, v_enrol_offering
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_enrol_status = 'DROPPED' THEN
    RAISE EXCEPTION 'That pupil dropped this subject, so a mark cannot be entered for them'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT co.assessment_scheme_id, co.grading_scale_id
    INTO v_scheme_id, v_scale_id
    FROM course_offerings co WHERE co.id = NEW.course_offering_id;

  IF v_scheme_id IS NULL OR v_scale_id IS NULL THEN
    RAISE EXCEPTION
      'This offering has no assessment scheme or grading scale set, so marks cannot be entered for it yet'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT ac.assessment_scheme_id, ac.max_raw_score, ac.code
    INTO v_component_scheme, v_max_raw, v_component_code
    FROM assessment_components ac WHERE ac.id = NEW.assessment_component_id;

  IF v_component_scheme IS DISTINCT FROM v_scheme_id THEN
    RAISE EXCEPTION
      'Component "%" belongs to a different assessment scheme than this offering uses',
      v_component_code
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.raw_score IS NOT NULL AND NEW.raw_score > v_max_raw THEN
    RAISE EXCEPTION
      'A score of % is above the maximum of % for component "%"',
      NEW.raw_score, v_max_raw, v_component_code
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT cr.id, cr.status INTO v_result_id, v_result_status
    FROM course_results cr WHERE cr.course_enrollment_id = NEW.course_enrollment_id;

  IF v_result_status = 'LOCKED' THEN
    v_amendment := current_grade_amendment();
    IF v_amendment.id IS NULL
       OR v_amendment.course_result_id IS DISTINCT FROM v_result_id
       OR v_amendment.assessment_component_id IS DISTINCT FROM NEW.assessment_component_id
       OR v_amendment.new_raw_score IS DISTINCT FROM NEW.raw_score
       OR v_amendment.new_special_code IS DISTINCT FROM NEW.special_code THEN
      RAISE EXCEPTION
        'This result has been published, so the mark can only be changed through an approved grade amendment'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;

  -- First mark against this scheme settles the weighting.
  UPDATE assessment_schemes
     SET locked_at = now()
   WHERE id = v_scheme_id AND locked_at IS NULL;

  RETURN NEW;
END;
$$;

-- Mark history: a change made under an amendment is AFTER_PUBLICATION and
-- names the amendment, so the history says who allowed it, not just who typed.
CREATE OR REPLACE FUNCTION record_mark_revision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_result_status result_status;
  v_phase         mark_change_phase;
  v_amendment     grade_amendments;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.raw_score IS NOT DISTINCT FROM OLD.raw_score
     AND NEW.special_code IS NOT DISTINCT FROM OLD.special_code THEN
    RETURN NULL;
  END IF;

  SELECT cr.status INTO v_result_status
    FROM course_results cr WHERE cr.course_enrollment_id = NEW.course_enrollment_id;

  v_phase := CASE WHEN v_result_status = 'LOCKED'
                  THEN 'AFTER_PUBLICATION'::mark_change_phase
                  ELSE 'BEFORE_PUBLICATION'::mark_change_phase END;
  IF v_phase = 'AFTER_PUBLICATION' THEN
    v_amendment := current_grade_amendment();
  END IF;

  INSERT INTO mark_revisions (
    mark_id, old_raw_score, new_raw_score, old_special_code, new_special_code,
    phase, reason, changed_by, grade_amendment_id
  ) VALUES (
    NEW.id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.raw_score END,
    NEW.raw_score,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.special_code END,
    NEW.special_code,
    v_phase,
    COALESCE(v_amendment.reason, nullif(current_setting('sms.mark_change_reason', true), '')),
    COALESCE(NEW.updated_by, NEW.entered_by),
    v_amendment.id
  );

  RETURN NULL;
END;
$$;

-- Course results: a LOCKED result may be recomputed under the amendment that
-- names it, and only that one.
CREATE OR REPLACE FUNCTION reject_change_to_locked_result()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_amendment grade_amendments;
BEGIN
  IF OLD.status = 'LOCKED' AND NEW.status = 'LOCKED' THEN
    v_amendment := current_grade_amendment();
    IF v_amendment.id IS NOT NULL AND v_amendment.course_result_id = OLD.id THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION
      'This result is published and cannot be edited directly. Raise a grade amendment instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- Report card lines: frozen unless DRAFT, as before, except that the card an
-- approved amendment names may have its lines UPDATED while it is reissued.
-- (The card row itself already allows a reissue: a higher version, with the
-- old one archived to report_card_revisions first.)
CREATE OR REPLACE FUNCTION assert_card_is_draft()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_card_id   uuid;
  v_status    report_status;
  v_amendment grade_amendments;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_card_id := OLD.report_card_id;
  ELSE
    v_card_id := NEW.report_card_id;
  END IF;
  SELECT status INTO v_status FROM report_cards WHERE id = v_card_id;
  -- Null means the card is going too, in this same statement: a cascading
  -- delete of a DRAFT card, which is allowed.
  IF v_status IS NULL OR v_status = 'DRAFT' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    v_amendment := current_grade_amendment();
    IF v_amendment.id IS NOT NULL AND v_amendment.report_card_id = v_card_id THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION
    'This report card is no longer a draft, so its subject lines cannot be changed'
    USING ERRCODE = 'restrict_violation';
END;
$$;

-- Row Level Security, like every other table (20261024090000).
ALTER TABLE "grade_amendments" ENABLE ROW LEVEL SECURITY;
