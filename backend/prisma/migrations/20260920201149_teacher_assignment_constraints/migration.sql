-- ─────────────────────────────────────────────────────────────────────────────
-- Teacher assignments: constraints Prisma cannot express
-- ─────────────────────────────────────────────────────────────────────────────

-- One LIVE assignment per teacher per offering.
--
-- Partial, so the history survives: a teacher who hands a class over keeps the
-- closed row and the replacement gets a new one. Without this, reassigning
-- twice would leave two live rows and "who may enter marks for this class"
-- would have two answers.
CREATE UNIQUE INDEX offering_teachers_one_live_per_offering
  ON "course_offering_teachers" (course_offering_id, teacher_user_id)
  WHERE unassigned_at IS NULL;

-- THE LOOKUP EVERY TEACHER REQUEST MAKES.
--
-- AccessScope.assignedOfferingIds resolves through this index on every request
-- from a teacher, exactly as the guardian index does for parents (schema §28).
-- Partial because only live assignments grant rights: a teacher removed from a
-- class must lose marks entry and attendance on their next request, not at
-- token expiry.
CREATE INDEX offering_teachers_teacher_live_idx
  ON "course_offering_teachers" (teacher_user_id)
  WHERE unassigned_at IS NULL;

-- An unassigned row must say when. Otherwise "unassigned" and "still live"
-- become indistinguishable after the fact.
ALTER TABLE "course_offering_teachers" ADD CONSTRAINT offering_teachers_unassigned_has_time
  CHECK (unassigned_at IS NULL OR unassigned_at >= created_at);
