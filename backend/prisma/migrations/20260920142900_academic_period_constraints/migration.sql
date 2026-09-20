-- ─────────────────────────────────────────────────────────────────────────────
-- Academic periods: constraints Prisma cannot express
--
-- The composite foreign key to `levels` is already in place from the Prisma
-- migration, and it is what makes "a semester under a JHS level" impossible.
-- These add the rules that sit alongside it.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE "academic_periods" ADD CONSTRAINT academic_periods_dates_ordered
  CHECK (start_date <= end_date);

-- Three terms, or two semesters plus a summer session.
ALTER TABLE "academic_periods" ADD CONSTRAINT academic_periods_sequence_range
  CHECK (sequence BETWEEN 1 AND 4);

-- A summer session is a University idea. A JHS "summer term" would silently
-- acquire semester semantics downstream — GPA weighting, credit hours — so it
-- is refused at the source.
ALTER TABLE "academic_periods" ADD CONSTRAINT academic_periods_summer_is_semester_only
  CHECK (period_type = 'SEMESTER' OR kind = 'REGULAR');

-- TERMS OF ONE LEVEL NEVER OVERLAP.
--
-- Scoped to the level deliberately: SHS Term 2 and a University semester may
-- run concurrently, and routinely do. What must not happen is two periods of
-- the SAME level overlapping, because then "which period does this mark belong
-- to" has no answer.
--
-- btree_gist (from the first migration) is what allows mixing uuid equality
-- with range overlap in one exclusion constraint.
ALTER TABLE "academic_periods" ADD CONSTRAINT academic_periods_no_overlap_per_level
  EXCLUDE USING gist (
    level_id WITH =,
    daterange(start_date, end_date, '[]') WITH &&
  );

-- A period must fall inside its academic year.
--
-- Not expressible as a CHECK, because it reads another table. A term running
-- past the end of its year would corrupt every rollup that groups by year.
CREATE OR REPLACE FUNCTION assert_period_within_academic_year()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_start date;
  v_end   date;
  v_name  text;
BEGIN
  SELECT ay.start_date, ay.end_date, ay.name
    INTO v_start, v_end, v_name
    FROM academic_years ay
   WHERE ay.id = NEW.academic_year_id;

  IF NEW.start_date < v_start OR NEW.end_date > v_end THEN
    RAISE EXCEPTION
      'Period % (% to %) falls outside academic year % (% to %)',
      NEW.name, NEW.start_date, NEW.end_date, v_name, v_start, v_end
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER academic_periods_within_year
  BEFORE INSERT OR UPDATE ON "academic_periods"
  FOR EACH ROW EXECUTE FUNCTION assert_period_within_academic_year();
