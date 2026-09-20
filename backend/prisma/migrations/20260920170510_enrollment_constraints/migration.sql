-- ─────────────────────────────────────────────────────────────────────────────
-- Enrollments: the uniqueness rules everything downstream depends on
-- ─────────────────────────────────────────────────────────────────────────────

-- Offerings snapshot the course's credit hours, so the same equivalence rule
-- applies here as on the catalogue.
ALTER TABLE "course_offerings" ADD CONSTRAINT offerings_credit_hours_match_period_type
  CHECK ((period_type = 'SEMESTER') = (credit_hours IS NOT NULL));

ALTER TABLE "course_offerings" ADD CONSTRAINT offerings_periods_per_week_positive
  CHECK (periods_per_week > 0);

ALTER TABLE "course_offerings" ADD CONSTRAINT offerings_session_length_positive
  CHECK (session_length > 0);

ALTER TABLE "course_offerings" ADD CONSTRAINT offerings_max_enrollment_positive
  CHECK (max_enrollment IS NULL OR max_enrollment > 0);

-- ── class_group_enrollments ──────────────────────────────────────────────────

ALTER TABLE "class_group_enrollments" ADD CONSTRAINT class_enrollment_dates_ordered
  CHECK (end_date IS NULL OR end_date >= start_date);

-- ONE ACTIVE CLASS PER STUDENT PER YEAR.
--
-- Partial, so the history survives: a student who transfers from 2SCI-A to
-- 2SCI-B keeps the first row as TRANSFERRED and gains a second as ACTIVE.
-- Without this, a pupil could sit in two classes at once and every register,
-- report and class position would have two answers.
CREATE UNIQUE INDEX class_enrollments_one_active_per_year
  ON "class_group_enrollments" (student_id, academic_year_id)
  WHERE status = 'ACTIVE';

-- ── course_enrollments ───────────────────────────────────────────────────────

-- NO TAKING THE SAME COURSE TWICE IN ONE PERIOD.
--
-- Excludes DROPPED so a student may re-register after dropping, which is the
-- ordinary case during a registration window. A duplicate live registration
-- would double-count the course in the GPA and produce two sets of marks for
-- one subject.
CREATE UNIQUE INDEX course_enrollments_one_live_per_course_period
  ON "course_enrollments" (student_id, academic_period_id, course_id)
  WHERE status <> 'DROPPED';

-- A STUDENT MAY ONLY BE ENROLLED WITHIN THEIR OWN LEVEL.
--
-- Not expressible as a CHECK, because it compares two other tables. Enrolling
-- a JHS pupil in a University course would put them on a GPA-weighted
-- transcript they can never complete.
CREATE OR REPLACE FUNCTION assert_course_enrollment_level_matches()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_student_level  uuid;
  v_offering_level uuid;
BEGIN
  SELECT s.current_level_id INTO v_student_level FROM students s WHERE s.id = NEW.student_id;
  SELECT o.level_id INTO v_offering_level
    FROM course_offerings o WHERE o.id = NEW.course_offering_id;

  IF v_student_level IS DISTINCT FROM v_offering_level THEN
    RAISE EXCEPTION 'That course belongs to a different level than the student'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER course_enrollments_level_guard
  BEFORE INSERT OR UPDATE ON "course_enrollments"
  FOR EACH ROW EXECUTE FUNCTION assert_course_enrollment_level_matches();

CREATE OR REPLACE FUNCTION assert_class_enrollment_level_matches()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_student_level uuid;
  v_class_level   uuid;
BEGIN
  SELECT s.current_level_id INTO v_student_level FROM students s WHERE s.id = NEW.student_id;
  SELECT c.level_id INTO v_class_level FROM class_groups c WHERE c.id = NEW.class_group_id;

  IF v_student_level IS DISTINCT FROM v_class_level THEN
    RAISE EXCEPTION 'That class belongs to a different level than the student'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER class_enrollments_level_guard
  BEFORE INSERT OR UPDATE ON "class_group_enrollments"
  FOR EACH ROW EXECUTE FUNCTION assert_class_enrollment_level_matches();
