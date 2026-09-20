-- ─────────────────────────────────────────────────────────────────────────────
-- Academic years: constraints Prisma cannot express
-- ─────────────────────────────────────────────────────────────────────────────

-- A year that ends before it starts would quietly corrupt every date range
-- derived from it — term boundaries, fee due dates, attendance windows.
ALTER TABLE "academic_years" ADD CONSTRAINT academic_years_dates_ordered
  CHECK (start_date < end_date);

-- EXACTLY ONE CURRENT YEAR.
--
-- This is why it is an index rather than application logic: "clear the old
-- current, set the new one" is two statements, and two administrators doing it
-- at once would otherwise leave two current years. Every downstream default —
-- which year a new enrolment belongs to, which year a report covers — would
-- then depend on row order. The partial index makes that state unreachable.
CREATE UNIQUE INDEX academic_years_single_current
  ON "academic_years" ((is_current))
  WHERE is_current;

-- Years must not overlap. Ranges are the natural way to say this, and
-- btree_gist (created in the first migration) is what allows mixing the
-- overlap operator into an exclusion constraint.
ALTER TABLE "academic_years" ADD CONSTRAINT academic_years_no_overlap
  EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&);
