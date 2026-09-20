-- ─────────────────────────────────────────────────────────────────────────────
-- Courses: constraints Prisma cannot express
-- ─────────────────────────────────────────────────────────────────────────────

-- CREDIT HOURS EXACTLY WHEN THE LEVEL RUNS SEMESTERS.
--
-- This is the other half of schema §3.1. A University course carries GPA
-- weight and must declare its credit hours; a JHS subject has no such concept
-- and must not pretend to. Writing it as an equivalence rather than two
-- separate rules means neither direction can be forgotten.
--
-- It is only expressible because period_type is carried on the row by the
-- composite foreign key to levels.
ALTER TABLE "courses" ADD CONSTRAINT courses_credit_hours_match_period_type
  CHECK ((period_type = 'SEMESTER') = (default_credit_hours IS NOT NULL));

-- A course nobody can timetable is not a course.
ALTER TABLE "courses" ADD CONSTRAINT courses_periods_per_week_positive
  CHECK (default_periods_per_week > 0);

ALTER TABLE "courses" ADD CONSTRAINT courses_session_length_positive
  CHECK (default_session_length > 0);

ALTER TABLE "courses" ADD CONSTRAINT courses_credit_hours_positive
  CHECK (default_credit_hours IS NULL OR default_credit_hours > 0);

-- A department belongs to a level; a course must not borrow one from another.
CREATE OR REPLACE FUNCTION assert_course_department_matches_level()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_dept_level uuid;
BEGIN
  IF NEW.department_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT d.level_id INTO v_dept_level FROM departments d WHERE d.id = NEW.department_id;

  IF v_dept_level IS DISTINCT FROM NEW.level_id THEN
    RAISE EXCEPTION 'That department belongs to a different level'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER courses_department_level_guard
  BEFORE INSERT OR UPDATE ON "courses"
  FOR EACH ROW EXECUTE FUNCTION assert_course_department_matches_level();
