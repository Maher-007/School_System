-- ─────────────────────────────────────────────────────────────────────────────
-- Terminal reports: constraints Prisma cannot express
--
-- A published report card is the school's formal statement about a child, and
-- a parent has read it. Everything here exists to make sure it keeps saying
-- what it said.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Which column set applies ─────────────────────────────────────────────────

-- NO GPA ON A JHS REPORT.
--
-- A grade point average is a University construct. Allowing it on a TERM card
-- means it eventually gets populated with a zero, and a zero on a report card
-- reads as a failure rather than as "not applicable". The column set a card
-- may use follows from its period type, exactly as in §3.1.
ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_no_gpa_on_term
  CHECK (period_type = 'SEMESTER' OR (
    semester_gpa IS NULL AND cgpa IS NULL AND
    semester_credits_attempted IS NULL AND semester_credits_earned IS NULL AND
    semester_quality_points IS NULL AND cumulative_credits IS NULL AND
    cumulative_quality_points IS NULL
  ));

-- The converse: a published SEMESTER card without a GPA is missing the single
-- number a University student's standing is judged on.
ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_semester_published_has_gpa
  CHECK (status <> 'PUBLISHED' OR period_type = 'TERM'
         OR (semester_gpa IS NOT NULL AND cgpa IS NOT NULL));

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_published_has_timestamp
  CHECK (status <> 'PUBLISHED' OR (published_at IS NOT NULL AND published_by IS NOT NULL));

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_reviewed_has_author
  CHECK (status = 'DRAFT' OR reviewed_by IS NOT NULL);

-- Withdrawing a published card is a serious act and has to say why: the parent
-- has already read it, and "it disappeared" is not an explanation.
ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_withdrawn_has_reason
  CHECK (status <> 'WITHDRAWN' OR withdrawn_reason IS NOT NULL);

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_version_positive
  CHECK (version >= 1);

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_average_range
  CHECK (overall_average IS NULL OR (overall_average >= 0 AND overall_average <= 100));

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_attendance_rate_range
  CHECK (attendance_rate IS NULL OR (attendance_rate >= 0 AND attendance_rate <= 100));

-- A pupil cannot be present at more sessions than were recorded. Both columns
-- are snapshots, and a snapshot that contradicts itself is worse than none:
-- the attendance rate printed beside it would be above 100%.
ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_attendance_present_within_recorded
  CHECK (attendance_sessions_present IS NULL OR attendance_sessions_recorded IS NULL
         OR attendance_sessions_present <= attendance_sessions_recorded);

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_days_present_within_open
  CHECK (days_present IS NULL OR days_school_open IS NULL OR days_present <= days_school_open);

ALTER TABLE "report_cards" ADD CONSTRAINT report_cards_position_within_class
  CHECK (overall_position IS NULL OR class_size IS NULL
         OR (overall_position > 0 AND overall_position <= class_size));

ALTER TABLE "report_card_lines" ADD CONSTRAINT report_card_lines_position_within_class
  CHECK ("position" IS NULL OR ("position" > 0 AND "position" <= class_size));

ALTER TABLE "report_card_lines" ADD CONSTRAINT report_card_lines_score_range
  CHECK (total_score IS NULL OR (total_score >= 0 AND total_score <= 100));

-- ── Signatures ───────────────────────────────────────────────────────────────

-- A signature is on ONE card or on a WHOLE CLASS, never ambiguously both and
-- never on nothing.
ALTER TABLE "report_card_signoffs" ADD CONSTRAINT report_card_signoffs_exactly_one_target
  CHECK ((report_card_batch_id IS NOT NULL) <> (report_card_id IS NOT NULL));

-- One signature per role per thing signed. NULLS NOT DISTINCT is required
-- because one of the two target columns is always null, and without it the
-- same head of school could sign the same batch repeatedly.
CREATE UNIQUE INDEX report_card_signoffs_one_per_role
  ON "report_card_signoffs" (report_card_batch_id, report_card_id, signer_role)
  NULLS NOT DISTINCT;

-- Append-only. A signature that can be quietly withdrawn is not a signature.
CREATE TRIGGER report_card_signoffs_append_only
  BEFORE UPDATE OR DELETE ON "report_card_signoffs"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

CREATE TRIGGER report_card_revisions_append_only
  BEFORE UPDATE OR DELETE ON "report_card_revisions"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- ── Publication freezes the card ─────────────────────────────────────────────

-- THE CENTRAL RULE OF THIS SECTION.
--
-- Once a card is PUBLISHED, a parent has read it. Its numbers may not change
-- underneath them. The only permitted transitions are the ones that are
-- themselves visible and accountable:
--
--   PUBLISHED -> WITHDRAWN   with a reason
--   PUBLISHED -> PUBLISHED   only as a reissue, which increments the version
--                            and archives the old one to report_card_revisions
--
-- Anything else — a quietly corrected average, a changed remark, a position
-- nudged up — is refused. Reissuing is checked by looking for the archived
-- revision rather than by trusting a flag, so the audit trail cannot be
-- skipped by a caller that simply bumps the version.
CREATE OR REPLACE FUNCTION assert_published_card_is_frozen()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_archived integer;
BEGIN
  IF OLD.status <> 'PUBLISHED' THEN
    RETURN NEW;
  END IF;

  IF NEW.status = 'WITHDRAWN' THEN
    RETURN NEW;
  END IF;

  IF NEW.version > OLD.version THEN
    SELECT count(*) INTO v_archived
      FROM report_card_revisions
     WHERE report_card_id = OLD.id AND version = OLD.version;

    IF v_archived = 0 THEN
      RAISE EXCEPTION
        'Version % of this report card must be archived to report_card_revisions before it is superseded',
        OLD.version
        USING ERRCODE = 'restrict_violation';
    END IF;

    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'This report card is published and cannot be edited. Withdraw it, or reissue it as a new version through a grade amendment.'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER report_cards_frozen_once_published
  BEFORE UPDATE ON "report_cards"
  FOR EACH ROW EXECUTE FUNCTION assert_published_card_is_frozen();

-- Lines and their components are the frozen snapshot. They may be rebuilt
-- freely while the card is DRAFT — that is what DRAFT is for — and not at all
-- afterwards.
CREATE OR REPLACE FUNCTION assert_card_is_draft()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_card_id uuid;
  v_status  report_status;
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

  RAISE EXCEPTION
    'This report card is no longer a draft, so its subject lines cannot be changed'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER report_card_lines_draft_only
  BEFORE INSERT OR UPDATE OR DELETE ON "report_card_lines"
  FOR EACH ROW EXECUTE FUNCTION assert_card_is_draft();

-- ── The card must agree with what it was built from ──────────────────────────

-- A line's snapshot columns are copied from a course_result. This checks that
-- the result it names actually belongs to the pupil whose card this is.
--
-- Without it, a line could carry another child's score — and because the line
-- is a snapshot, nothing downstream would ever notice. That is the specific
-- failure that makes this worth a trigger: the duplication which protects the
-- report from later edits also hides a mismatch introduced at build time.
CREATE OR REPLACE FUNCTION assert_line_matches_card_student()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_card_student   uuid;
  v_card_period    uuid;
  v_result_student uuid;
  v_result_period  uuid;
BEGIN
  SELECT student_id, academic_period_id INTO v_card_student, v_card_period
    FROM report_cards WHERE id = NEW.report_card_id;

  SELECT student_id, academic_period_id INTO v_result_student, v_result_period
    FROM course_results WHERE id = NEW.course_result_id;

  IF v_result_student IS DISTINCT FROM v_card_student THEN
    RAISE EXCEPTION
      'This report line carries a result belonging to a different pupil'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF v_result_period IS DISTINCT FROM v_card_period THEN
    RAISE EXCEPTION
      'This report line carries a result from a different term'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER report_card_lines_match_card
  BEFORE INSERT OR UPDATE ON "report_card_lines"
  FOR EACH ROW EXECUTE FUNCTION assert_line_matches_card_student();

-- ── Publishing a result locks it ─────────────────────────────────────────────

-- Publication is the moment §13's draft layer stops being a draft. Locking the
-- underlying course_results here, rather than in the application, means a card
-- cannot be published while leaving its source marks editable — which would
-- let a teacher change a score that a parent is already reading.
CREATE OR REPLACE FUNCTION lock_results_on_publication()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status IS DISTINCT FROM 'PUBLISHED' THEN
    UPDATE course_results
       SET status = 'LOCKED', locked_at = now()
     WHERE id IN (SELECT course_result_id FROM report_card_lines
                   WHERE report_card_id = NEW.id)
       AND status <> 'LOCKED';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER report_cards_lock_results
  AFTER UPDATE ON "report_cards"
  FOR EACH ROW EXECUTE FUNCTION lock_results_on_publication();
