-- ─────────────────────────────────────────────────────────────────────────────
-- People and academic structure: constraints Prisma cannot express
--
-- Same standing rule as the identity module: invariants the application layer
-- must not be the sole guard for live here, so a service bug or a direct psql
-- session cannot persist an invalid row.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── institutions ─────────────────────────────────────────────────────────────

-- Exactly one institution per deployment (assumption A1). The column is already
-- UNIQUE, so pinning it to true permits precisely one row.
ALTER TABLE "institutions" ADD CONSTRAINT institutions_singleton_only
  CHECK (singleton);

-- ── levels ───────────────────────────────────────────────────────────────────

-- Three terms or two semesters, plus an optional summer session.
ALTER TABLE "levels" ADD CONSTRAINT levels_periods_per_year_range
  CHECK (periods_per_year BETWEEN 1 AND 4);

-- ── programmes / year_groups ─────────────────────────────────────────────────

ALTER TABLE "programmes" ADD CONSTRAINT programmes_duration_range
  CHECK (duration_years BETWEEN 1 AND 7);

ALTER TABLE "year_groups" ADD CONSTRAINT year_groups_ordinal_positive
  CHECK (ordinal >= 1);

-- ── staff_profiles ───────────────────────────────────────────────────────────

ALTER TABLE "staff_profiles" ADD CONSTRAINT staff_work_phone_e164_format
  CHECK (work_phone_e164 IS NULL OR work_phone_e164 ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE "staff_profiles" ADD CONSTRAINT staff_work_email_format
  CHECK (work_email IS NULL OR work_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');

-- ── staff_contact_visibility ─────────────────────────────────────────────────

-- A tel: or sms: link cannot be offered while the number itself is hidden.
-- Without this, a UI bug could render a call button for a number the staff
-- member never agreed to expose (brief §10B).
ALTER TABLE "staff_contact_visibility" ADD CONSTRAINT contact_call_requires_visible_phone
  CHECK (NOT (allow_call OR allow_sms) OR show_work_phone);

-- ── students ─────────────────────────────────────────────────────────────────

-- An external exam index is unique among live students, but many students have
-- none, and a withdrawn student must not block reissuing theirs.
CREATE UNIQUE INDEX students_index_number_active_key
  ON "students" (index_number)
  WHERE index_number IS NOT NULL AND deleted_at IS NULL;

-- ── student_guardians ────────────────────────────────────────────────────────

-- One primary contact per child: the person the school calls first.
CREATE UNIQUE INDEX student_guardians_one_primary
  ON "student_guardians" (student_id)
  WHERE is_primary AND status = 'ACTIVE';

-- THE HOTTEST AUTHORIZATION LOOKUP IN THE SYSTEM (schema §28).
--
-- Every parent request resolves AccessScope.linkedStudentIds through this
-- index. It is partial because only ACTIVE links may ever grant access: a
-- revoked guardian must stop seeing a child immediately, not at token expiry.
CREATE INDEX student_guardians_guardian_active_idx
  ON "student_guardians" (guardian_user_id)
  WHERE status = 'ACTIVE';

-- ── link_codes ───────────────────────────────────────────────────────────────

-- Finds the live code for a child without scanning redeemed or revoked ones.
CREATE INDEX link_codes_student_open_idx
  ON "link_codes" (student_id, purpose)
  WHERE redeemed_at IS NULL AND revoked_at IS NULL;
