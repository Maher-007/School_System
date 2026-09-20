-- ─────────────────────────────────────────────────────────────────────────────
-- Class groups: constraints Prisma cannot express
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE "class_groups" ADD CONSTRAINT class_groups_capacity_positive
  CHECK (capacity IS NULL OR capacity > 0);

-- A CLASS TEACHER MUST ACTUALLY BE STAFF.
--
-- This is not bookkeeping. The class teacher signs terminal reports, sees every
-- student in the class, and can message every parent in it at once. Pointing
-- the column at an arbitrary user — a parent, a student — would hand exactly
-- those powers to them. The foreign key only says "a user"; this says which.
CREATE OR REPLACE FUNCTION assert_class_teacher_is_staff()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.class_teacher_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM staff_profiles sp WHERE sp.user_id = NEW.class_teacher_user_id
  ) THEN
    RAISE EXCEPTION 'A class teacher must be a member of staff'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER class_groups_teacher_is_staff
  BEFORE INSERT OR UPDATE ON "class_groups"
  FOR EACH ROW EXECUTE FUNCTION assert_class_teacher_is_staff();

-- A programme belongs to a level; a class must not borrow one from another.
-- Without this, "BSc CS Level 200" could be attached to a JHS class and every
-- downstream curriculum lookup would quietly return the wrong courses.
CREATE OR REPLACE FUNCTION assert_class_programme_matches_level()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_level uuid;
BEGIN
  IF NEW.programme_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT p.level_id INTO v_level FROM programmes p WHERE p.id = NEW.programme_id;

  IF v_level IS DISTINCT FROM NEW.level_id THEN
    RAISE EXCEPTION 'That programme belongs to a different level'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER class_groups_programme_level_guard
  BEFORE INSERT OR UPDATE ON "class_groups"
  FOR EACH ROW EXECUTE FUNCTION assert_class_programme_matches_level();
