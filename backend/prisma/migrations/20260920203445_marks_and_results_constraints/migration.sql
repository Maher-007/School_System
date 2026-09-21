-- ─────────────────────────────────────────────────────────────────────────────
-- Marks & results: constraints Prisma cannot express
--
-- Marks are the data a parent will argue about. Every rule here exists so that
-- a wrong number is REFUSED at the point of entry rather than discovered on a
-- report card, by which time it has already been believed.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Grading scales ───────────────────────────────────────────────────────────

ALTER TABLE "grading_scales" ADD CONSTRAINT grading_scales_pass_mark_range
  CHECK (pass_mark >= 0 AND pass_mark <= 100);

-- Half-up to 0, 1 or 2 places. Beyond that the rounding is theatre: nobody
-- awards a grade on the third decimal of a percentage.
ALTER TABLE "grading_scales" ADD CONSTRAINT grading_scales_score_decimals_range
  CHECK (score_decimals BETWEEN 0 AND 2);

ALTER TABLE "grading_scales" ADD CONSTRAINT grading_scales_version_positive
  CHECK (version >= 1);

-- A scale cannot supersede itself.
ALTER TABLE "grading_scales" ADD CONSTRAINT grading_scales_supersedes_not_self
  CHECK (supersedes_id IS NULL OR supersedes_id <> id);

ALTER TABLE "grading_scale_bands" ADD CONSTRAINT grading_scale_bands_min_score_range
  CHECK (min_score >= 0 AND min_score <= 100);

-- A GRADE_POINTS scale exists to produce a GPA. A band without a grade point
-- would silently contribute nothing, and the GPA would come out low with no
-- indication why.
ALTER TABLE "grading_scale_bands" ADD CONSTRAINT grading_scale_bands_points_require_value
  CHECK (scale_type <> 'GRADE_POINTS' OR grade_point IS NOT NULL);

ALTER TABLE "grading_scale_bands" ADD CONSTRAINT grading_scale_bands_grade_point_range
  CHECK (grade_point IS NULL OR (grade_point >= 0 AND grade_point <= 5));

-- ACTIVATION: THE SCALE MUST COVER EVERY POSSIBLE SCORE.
--
-- Bands carry a lower bound only, so overlaps and gaps in the middle are
-- impossible by construction. The one hole the construction cannot close is at
-- the BOTTOM: if the lowest band starts at 40, a pupil who scored 12 matches
-- no band and gets no grade at all. Exactly one band at 0 closes it.
--
-- Checked on activation rather than on every band insert, because a scale is
-- built band by band and is legitimately incomplete while still DRAFT.
CREATE OR REPLACE FUNCTION assert_grading_scale_is_complete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_bands       integer;
  v_zero_bands  integer;
BEGIN
  IF NEW.status <> 'ACTIVE' OR (TG_OP = 'UPDATE' AND OLD.status = 'ACTIVE') THEN
    RETURN NEW;
  END IF;

  SELECT count(*), count(*) FILTER (WHERE min_score = 0)
    INTO v_bands, v_zero_bands
    FROM grading_scale_bands
   WHERE grading_scale_id = NEW.id;

  IF v_bands = 0 THEN
    RAISE EXCEPTION 'Grading scale "%" has no bands, so it cannot be activated', NEW.name
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_zero_bands <> 1 THEN
    RAISE EXCEPTION
      'Grading scale "%" must have exactly one band starting at 0 (found %), otherwise low scores match no band',
      NEW.name, v_zero_bands
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER grading_scales_completeness_on_activation
  BEFORE INSERT OR UPDATE ON "grading_scales"
  FOR EACH ROW EXECUTE FUNCTION assert_grading_scale_is_complete();

-- IMMUTABLE ONCE USED.
--
-- Rewriting a band from "A1 starts at 80" to "A1 starts at 75" would restate
-- every result ever graded on that scale, including report cards already in
-- parents' hands, with no record that anything changed. Corrections create a
-- new VERSION of the scale instead, and old results keep pointing at the old
-- one. This is the same reasoning as the fee ledger being append-only (§3.2).
CREATE OR REPLACE FUNCTION reject_change_to_scale_in_use()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_scale_id uuid;
  v_in_use   boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_scale_id := OLD.grading_scale_id;
  ELSE
    v_scale_id := NEW.grading_scale_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM course_results cr WHERE cr.grading_scale_id = v_scale_id
    UNION ALL
    SELECT 1 FROM course_offerings co
      JOIN grading_scales gs ON gs.id = co.grading_scale_id
     WHERE co.grading_scale_id = v_scale_id AND gs.status = 'ACTIVE'
  ) INTO v_in_use;

  IF v_in_use THEN
    RAISE EXCEPTION
      'Grading scale % is in use, so its bands cannot be changed. Create a new version of the scale instead.',
      v_scale_id
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER grading_scale_bands_immutable_in_use
  BEFORE INSERT OR UPDATE OR DELETE ON "grading_scale_bands"
  FOR EACH ROW EXECUTE FUNCTION reject_change_to_scale_in_use();

-- ── Assessment schemes ───────────────────────────────────────────────────────

ALTER TABLE "assessment_components" ADD CONSTRAINT assessment_components_weight_range
  CHECK (weight_percent > 0 AND weight_percent <= 100);

ALTER TABLE "assessment_components" ADD CONSTRAINT assessment_components_max_raw_positive
  CHECK (max_raw_score > 0);

-- One default per scope. NULLS NOT DISTINCT is the point: without it, two rows
-- with (null, null) would both count as the institution-wide default, and
-- which one a course inherited would depend on row order.
CREATE UNIQUE INDEX assessment_schemes_one_default_per_scope
  ON "assessment_schemes" (level_id, course_id) NULLS NOT DISTINCT
  WHERE is_default;

-- WEIGHTS MUST SUM TO EXACTLY 100.
--
-- A scheme at 90% quietly marks every pupil out of 90 while presenting the
-- result as a percentage; one at 110% can award 104%. Neither is visible on
-- any single screen — only the total gives it away.
--
-- DEFERRABLE, because a scheme is legitimately unbalanced halfway through
-- being re-weighted: moving 30/70 to 20/20/60 passes through invalid states no
-- matter what order the writes happen in. The rule is that the TRANSACTION
-- must leave it summing to 100, not every statement within it.
CREATE OR REPLACE FUNCTION assert_component_weights_sum_to_100()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_scheme_id uuid;
  v_status    config_status;
  v_name      text;
  v_total     numeric(6,2);
BEGIN
  IF TG_TABLE_NAME = 'assessment_schemes' THEN
    v_scheme_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_scheme_id := OLD.assessment_scheme_id;
  ELSE
    v_scheme_id := NEW.assessment_scheme_id;
  END IF;

  SELECT status, name INTO v_status, v_name
    FROM assessment_schemes WHERE id = v_scheme_id;

  -- The scheme may have been deleted in this same transaction, and a DRAFT is
  -- allowed to be incomplete — that is what DRAFT means.
  IF v_status IS NULL OR v_status <> 'ACTIVE' THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(weight_percent), 0) INTO v_total
    FROM assessment_components WHERE assessment_scheme_id = v_scheme_id;

  IF v_total <> 100.00 THEN
    RAISE EXCEPTION
      'Assessment scheme "%" has component weights totalling %%%, but an ACTIVE scheme must total exactly 100%%',
      v_name, v_total
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER assessment_schemes_weights_total_100
  AFTER INSERT OR UPDATE ON "assessment_schemes"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_component_weights_sum_to_100();

CREATE CONSTRAINT TRIGGER assessment_components_weights_total_100
  AFTER INSERT OR UPDATE OR DELETE ON "assessment_components"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_component_weights_sum_to_100();

-- Once marks exist, the weighting is settled. Changing "exam is 70%" to "exam
-- is 60%" afterwards restates every total already computed from it, silently
-- and retroactively.
CREATE OR REPLACE FUNCTION reject_change_to_locked_scheme()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_scheme_id uuid;
  v_locked_at timestamptz;
  v_name      text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_scheme_id := OLD.assessment_scheme_id;
  ELSE
    v_scheme_id := NEW.assessment_scheme_id;
  END IF;

  SELECT locked_at, name INTO v_locked_at, v_name
    FROM assessment_schemes WHERE id = v_scheme_id;

  IF v_locked_at IS NOT NULL THEN
    RAISE EXCEPTION
      'Assessment scheme "%" already has marks entered against it, so its components cannot be changed',
      v_name
      USING ERRCODE = 'restrict_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER assessment_components_locked_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "assessment_components"
  FOR EACH ROW EXECUTE FUNCTION reject_change_to_locked_scheme();

-- ── Marks ────────────────────────────────────────────────────────────────────

-- A SCORE OR A CODE, NEVER BOTH AND NEVER NEITHER.
--
-- "Absent, 0" and "absent" are different claims: the first is a zero that
-- drags the average down, the second is a gap the teacher must resolve. A row
-- carrying both would be read as whichever the reading query happened to
-- prefer, and the two readings disagree about the pupil's total.
ALTER TABLE "marks" ADD CONSTRAINT marks_score_xor_special_code
  CHECK ((raw_score IS NOT NULL) <> (special_code IS NOT NULL));

ALTER TABLE "marks" ADD CONSTRAINT marks_raw_score_non_negative
  CHECK (raw_score IS NULL OR raw_score >= 0);

-- EVERYTHING A MARK MUST AGREE WITH, checked in one place.
--
--   * the enrollment is for the offering the mark claims, and is not DROPPED
--   * the component belongs to the offering's OWN assessment scheme — marking
--     a pupil against another subject's "Project" component would otherwise
--     insert cleanly and land in a total nobody can explain
--   * the raw score fits the component's maximum: 105 out of 100 is not a
--     generous mark, it is a typo
--   * the result is not LOCKED — after publication, changes go through a
--     grade amendment (two people, a reason, a reissued report card)
--
-- It also LOCKS THE SCHEME on the first mark, which is the moment the
-- weighting stops being a setting and starts being part of the results.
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
  v_result_status  result_status;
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

  SELECT cr.status INTO v_result_status
    FROM course_results cr WHERE cr.course_enrollment_id = NEW.course_enrollment_id;

  IF v_result_status = 'LOCKED' THEN
    RAISE EXCEPTION
      'This result has been published, so the mark can only be changed through a grade amendment'
      USING ERRCODE = 'restrict_violation';
  END IF;

  -- First mark against this scheme settles the weighting.
  UPDATE assessment_schemes
     SET locked_at = now()
   WHERE id = v_scheme_id AND locked_at IS NULL;

  RETURN NEW;
END;
$$;

CREATE TRIGGER marks_consistency_guard
  BEFORE INSERT OR UPDATE ON "marks"
  FOR EACH ROW EXECUTE FUNCTION assert_mark_is_consistent();

-- EVERY CHANGE IS RECORDED, BY THE DATABASE.
--
-- In the application this would be one forgotten await away from a gap in the
-- history, and the gap would only be noticed when a parent disputed the very
-- mark that went unrecorded. Here it cannot be skipped, including by a
-- migration or a psql session.
CREATE OR REPLACE FUNCTION record_mark_revision()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_result_status result_status;
  v_phase         mark_change_phase;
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

  INSERT INTO mark_revisions (
    mark_id, old_raw_score, new_raw_score, old_special_code, new_special_code,
    phase, reason, changed_by
  ) VALUES (
    NEW.id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.raw_score END,
    NEW.raw_score,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.special_code END,
    NEW.special_code,
    v_phase,
    -- Set by the amendment flow (§13 grade_amendments). Before publication
    -- there is nothing to justify, and the CHECK below reflects that.
    nullif(current_setting('sms.mark_change_reason', true), ''),
    COALESCE(NEW.updated_by, NEW.entered_by)
  );

  RETURN NULL;
END;
$$;

CREATE TRIGGER marks_record_revision
  AFTER INSERT OR UPDATE ON "marks"
  FOR EACH ROW EXECUTE FUNCTION record_mark_revision();

-- A change before publication is ordinary work. A change after it restates
-- something a parent has already read, and must say why.
ALTER TABLE "mark_revisions" ADD CONSTRAINT mark_revisions_reason_after_publication
  CHECK (phase <> 'AFTER_PUBLICATION' OR reason IS NOT NULL);

CREATE TRIGGER mark_revisions_append_only
  BEFORE UPDATE OR DELETE ON "mark_revisions"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- ── Course results ───────────────────────────────────────────────────────────

ALTER TABLE "course_results" ADD CONSTRAINT course_results_total_range
  CHECK (total_score IS NULL OR (total_score >= 0 AND total_score <= 100));

ALTER TABLE "course_results" ADD CONSTRAINT course_results_remark_length
  CHECK (teacher_remark IS NULL OR length(teacher_remark) <= 500);

ALTER TABLE "course_results" ADD CONSTRAINT course_results_position_positive
  CHECK ("position" IS NULL OR "position" > 0);

-- A submitted result has someone's name against it. "Who signed off on this?"
-- is the first question asked when a grade is queried.
ALTER TABLE "course_results" ADD CONSTRAINT course_results_submitted_has_author
  CHECK (status = 'IN_PROGRESS' OR (submitted_by IS NOT NULL AND submitted_at IS NOT NULL));

ALTER TABLE "course_results" ADD CONSTRAINT course_results_locked_has_timestamp
  CHECK (status <> 'LOCKED' OR locked_at IS NOT NULL);

-- Quality points are grade point times credit hours, and both are snapshots.
-- A result carrying one without the other produces a GPA silently missing a
-- course, which reads as a lower average rather than as an error.
ALTER TABLE "course_results" ADD CONSTRAINT course_results_quality_points_complete
  CHECK ((quality_points IS NOT NULL) = (grade_point IS NOT NULL AND credit_hours IS NOT NULL));

-- Published results do not change underneath the report card that quotes them.
CREATE OR REPLACE FUNCTION reject_change_to_locked_result()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'LOCKED' AND NEW.status = 'LOCKED' THEN
    RAISE EXCEPTION
      'This result is published and cannot be edited directly. Raise a grade amendment instead.'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER course_results_locked_guard
  BEFORE UPDATE ON "course_results"
  FOR EACH ROW EXECUTE FUNCTION reject_change_to_locked_result();

-- The grade must come from the scale the result claims to have been graded on.
-- Without this, a band from an older version of the scale could be recorded
-- against a result graded on the current one, and the label on the report card
-- would not correspond to any live band.
CREATE OR REPLACE FUNCTION assert_result_band_matches_scale()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_band_scale uuid;
BEGIN
  IF NEW.grading_scale_band_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT grading_scale_id INTO v_band_scale
    FROM grading_scale_bands WHERE id = NEW.grading_scale_band_id;

  IF v_band_scale IS DISTINCT FROM NEW.grading_scale_id THEN
    RAISE EXCEPTION
      'The recorded grade band belongs to grading scale %, not the scale % this result was graded on',
      v_band_scale, NEW.grading_scale_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER course_results_band_matches_scale
  BEFORE INSERT OR UPDATE ON "course_results"
  FOR EACH ROW EXECUTE FUNCTION assert_result_band_matches_scale();
