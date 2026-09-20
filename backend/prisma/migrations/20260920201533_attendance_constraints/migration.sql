-- ─────────────────────────────────────────────────────────────────────────────
-- Attendance: constraints Prisma cannot express
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE "class_sessions" ADD CONSTRAINT class_sessions_times_ordered
  CHECK (end_time > start_time);

-- Minutes late belong to a LATE mark and nothing else. A pupil marked PRESENT
-- with "12 minutes late" is two different claims about the same fact.
ALTER TABLE "student_attendance_records" ADD CONSTRAINT attendance_minutes_late_only_when_late
  CHECK (status = 'LATE' OR minutes_late IS NULL);

ALTER TABLE "student_attendance_records" ADD CONSTRAINT attendance_minutes_late_positive
  CHECK (minutes_late IS NULL OR minutes_late > 0);

-- THE REGISTER MUST MATCH THE ENROLLMENT.
--
-- A record points at an ENROLLMENT, not a student, and the carried columns —
-- student_id, session_date — are denormalised for query speed. This trigger
-- checks all of it in one place:
--
--   * the enrollment is for the SAME OFFERING as the session, so a register
--     cannot contain a pupil who never took the subject
--   * the carried student matches the enrollment's student
--   * the carried date matches the session's date
--
-- Denormalised columns that can disagree with their source are worse than no
-- denormalisation at all: every attendance percentage downstream would be
-- computed from whichever copy the query happened to read.
CREATE OR REPLACE FUNCTION assert_attendance_matches_enrollment()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_session_offering uuid;
  v_session_date     date;
  v_enrol_offering   uuid;
  v_enrol_student    uuid;
BEGIN
  SELECT cs.course_offering_id, cs.session_date
    INTO v_session_offering, v_session_date
    FROM class_sessions cs WHERE cs.id = NEW.class_session_id;

  SELECT ce.course_offering_id, ce.student_id
    INTO v_enrol_offering, v_enrol_student
    FROM course_enrollments ce WHERE ce.id = NEW.course_enrollment_id;

  IF v_enrol_offering IS DISTINCT FROM v_session_offering THEN
    RAISE EXCEPTION 'That student is not enrolled in the course this session belongs to'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.student_id IS DISTINCT FROM v_enrol_student THEN
    RAISE EXCEPTION 'The attendance record names a different student than its enrollment'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.session_date IS DISTINCT FROM v_session_date THEN
    RAISE EXCEPTION 'The attendance record date does not match its session'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER attendance_matches_enrollment
  BEFORE INSERT OR UPDATE ON "student_attendance_records"
  FOR EACH ROW EXECUTE FUNCTION assert_attendance_matches_enrollment();

-- Attendance cannot be taken for a lesson that did not happen.
CREATE OR REPLACE FUNCTION assert_session_not_cancelled()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT cs.status::text INTO v_status FROM class_sessions cs WHERE cs.id = NEW.class_session_id;

  IF v_status = 'CANCELLED' THEN
    RAISE EXCEPTION 'That lesson was cancelled, so attendance cannot be recorded for it'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER attendance_session_not_cancelled
  BEFORE INSERT OR UPDATE ON "student_attendance_records"
  FOR EACH ROW EXECUTE FUNCTION assert_session_not_cancelled();

-- The teacher dashboard's hottest query: "which registers are still to take".
CREATE INDEX class_sessions_pending_attendance_idx
  ON "class_sessions" (session_date)
  WHERE attendance_submitted_at IS NULL;
