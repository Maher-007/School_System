-- ─────────────────────────────────────────────────────────────────────────────
-- Identity & RBAC: constraints Prisma cannot express
--
-- Per the standing rule in schema.prisma: CHECK constraints, partial unique
-- indexes, NULLS NOT DISTINCT uniques and triggers live in hand-written SQL in
-- a migration. These carry invariants the application layer is not allowed to
-- be the only guard for — a service bug, a bad migration or a direct psql
-- session must not be able to persist an invalid row.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── users ────────────────────────────────────────────────────────────────────

-- Soft-deleted users must not block a new account reusing their identifiers,
-- so every uniqueness rule is partial. `email` and `username` are citext, so
-- these are already case-insensitive.
CREATE UNIQUE INDEX users_email_active_key
  ON "users" (email) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX users_mobile_active_key
  ON "users" (mobile_e164) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX users_username_active_key
  ON "users" (username) WHERE deleted_at IS NULL;

-- An account with no way to sign in is a support ticket waiting to happen.
ALTER TABLE "users" ADD CONSTRAINT users_has_login_identifier
  CHECK (email IS NOT NULL OR mobile_e164 IS NOT NULL OR username IS NOT NULL);

-- Basic shape only. Full validation is Zod's job at the edge (schema §2.1);
-- this is the backstop against a direct write.
ALTER TABLE "users" ADD CONSTRAINT users_email_format
  CHECK (email IS NULL OR email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$');

-- E.164, defaulting to +233 at input.
ALTER TABLE "users" ADD CONSTRAINT users_mobile_e164_format
  CHECK (mobile_e164 IS NULL OR mobile_e164 ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE "users" ADD CONSTRAINT users_landline_e164_format
  CHECK (landline_e164 IS NULL OR landline_e164 ~ '^\+[1-9][0-9]{7,14}$');

ALTER TABLE "users" ADD CONSTRAINT users_first_name_length
  CHECK (char_length(first_name) BETWEEN 1 AND 100);
ALTER TABLE "users" ADD CONSTRAINT users_last_name_length
  CHECK (char_length(last_name) BETWEEN 1 AND 100);

-- Fuzzy name search for the admin student/staff finder.
CREATE INDEX users_name_trgm_idx
  ON "users" USING gin ((first_name || ' ' || last_name) gin_trgm_ops);

-- ── user_invitations ─────────────────────────────────────────────────────────

-- An invitation with nowhere to send it cannot be delivered.
ALTER TABLE "user_invitations" ADD CONSTRAINT user_invitations_has_destination
  CHECK (email IS NOT NULL OR mobile_e164 IS NOT NULL);

-- ── auth_sessions ────────────────────────────────────────────────────────────

-- "Active sessions" in Security settings reads only live rows.
CREATE INDEX auth_sessions_user_active_idx
  ON "auth_sessions" (user_id) WHERE revoked_at IS NULL;

-- ── trusted_devices ──────────────────────────────────────────────────────────

-- A trusted device skips the login 2FA prompt, so its lifetime is capped in the
-- database rather than trusted to the code that creates it (A39).
ALTER TABLE "trusted_devices" ADD CONSTRAINT trusted_devices_max_30_days
  CHECK (expires_at <= created_at + interval '30 days');

-- ── mfa_factors ──────────────────────────────────────────────────────────────

-- A TOTP factor without a secret, or an SMS factor without a number, is not a
-- second factor at all.
ALTER TABLE "mfa_factors" ADD CONSTRAINT mfa_factors_type_payload
  CHECK (
    (type = 'TOTP' AND totp_secret_enc IS NOT NULL)
    OR (type = 'SMS' AND phone_e164 IS NOT NULL)
  );

-- One live factor of each type per user; disabled ones are kept for audit.
CREATE UNIQUE INDEX mfa_factors_user_type_active_key
  ON "mfa_factors" (user_id, type) WHERE disabled_at IS NULL;

-- ── mfa_recovery_codes ───────────────────────────────────────────────────────

CREATE INDEX mfa_recovery_codes_user_usable_idx
  ON "mfa_recovery_codes" (user_id)
  WHERE used_at IS NULL AND invalidated_at IS NULL;

-- ── verification_codes ───────────────────────────────────────────────────────

-- Either a 6-digit OTP hash or a signed link token — never neither.
ALTER TABLE "verification_codes" ADD CONSTRAINT verification_codes_has_secret
  CHECK (code_hash IS NOT NULL OR link_token_hash IS NOT NULL);

CREATE INDEX verification_codes_user_purpose_open_idx
  ON "verification_codes" (user_id, purpose) WHERE consumed_at IS NULL;

-- ── roles ────────────────────────────────────────────────────────────────────

-- 2FA is mandatory for admin-type roles (brief §17A). Enforced here so it
-- cannot be switched off by an UPDATE that bypasses the service layer.
ALTER TABLE "roles" ADD CONSTRAINT roles_admin_requires_mfa
  CHECK (base_role NOT IN ('SUPERADMIN', 'ADMIN') OR requires_mfa);

-- ── role_permissions ─────────────────────────────────────────────────────────

-- Guard rail: a permission may only be granted to a role whose base_role the
-- permission allows. This is what stops `refunds.approve` ever reaching a
-- PARENT-derived role, however the matrix is edited.
CREATE OR REPLACE FUNCTION assert_permission_allowed_for_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_base_role  base_role;
  v_allowed    base_role[];
  v_code       text;
BEGIN
  SELECT r.base_role INTO v_base_role FROM roles r WHERE r.id = NEW.role_id;
  SELECT p.allowed_base_roles, p.code INTO v_allowed, v_code
    FROM permissions p WHERE p.id = NEW.permission_id;

  IF NOT (v_base_role = ANY (v_allowed)) THEN
    RAISE EXCEPTION
      'Permission % cannot be granted to a % role', v_code, v_base_role
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER role_permissions_base_role_guard
  BEFORE INSERT OR UPDATE ON "role_permissions"
  FOR EACH ROW EXECUTE FUNCTION assert_permission_allowed_for_role();

-- ── user_role_assignments ────────────────────────────────────────────────────

-- Institution scope has no scope_id; every other scope must have one.
ALTER TABLE "user_role_assignments" ADD CONSTRAINT user_role_assignments_scope_shape
  CHECK ((scope_type = 'INSTITUTION') = (scope_id IS NULL));

-- NULLS NOT DISTINCT so two INSTITUTION-scoped grants of the same role to the
-- same user collide instead of silently duplicating (needs PostgreSQL 15+).
CREATE UNIQUE INDEX user_role_assignments_unique_active
  ON "user_role_assignments" (user_id, role_id, scope_type, scope_id)
  NULLS NOT DISTINCT
  WHERE revoked_at IS NULL;

-- The hottest authorization lookups (schema §28).
CREATE INDEX user_role_assignments_user_active_idx
  ON "user_role_assignments" (user_id) WHERE revoked_at IS NULL;
CREATE INDEX user_role_assignments_role_scope_active_idx
  ON "user_role_assignments" (role_id, scope_type, scope_id) WHERE revoked_at IS NULL;

-- A role may only be assigned over a scope type it declares.
CREATE OR REPLACE FUNCTION assert_scope_type_allowed_for_role()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_allowed scope_type[];
  v_key     text;
BEGIN
  SELECT r.allowed_scope_types, r.key INTO v_allowed, v_key
    FROM roles r WHERE r.id = NEW.role_id;

  IF NOT (NEW.scope_type = ANY (v_allowed)) THEN
    RAISE EXCEPTION
      'Role % cannot be assigned at % scope', v_key, NEW.scope_type
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER user_role_assignments_scope_guard
  BEFORE INSERT OR UPDATE ON "user_role_assignments"
  FOR EACH ROW EXECUTE FUNCTION assert_scope_type_allowed_for_role();

-- Locking yourself out of your own institution must be impossible.
--
-- Deliberately only fires when an existing SUPERADMIN grant is revoked or
-- removed, so it never blocks a fresh database that has no users yet.
CREATE OR REPLACE FUNCTION assert_superadmin_remains()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_was_superadmin boolean;
  v_remaining      integer;
BEGIN
  SELECT r.base_role = 'SUPERADMIN' INTO v_was_superadmin
    FROM roles r WHERE r.id = OLD.role_id;

  IF NOT COALESCE(v_was_superadmin, false) THEN
    RETURN NULL;
  END IF;

  -- Only care when the row stopped being an active grant.
  IF TG_OP = 'UPDATE' AND NEW.revoked_at IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*) INTO v_remaining
    FROM user_role_assignments ura
    JOIN roles r ON r.id = ura.role_id
   WHERE r.base_role = 'SUPERADMIN'
     AND ura.revoked_at IS NULL
     AND (ura.expires_at IS NULL OR ura.expires_at > now());

  IF v_remaining = 0 THEN
    RAISE EXCEPTION
      'At least one active superadmin assignment must always exist'
      USING ERRCODE = 'restrict_violation';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER user_role_assignments_last_superadmin_guard
  AFTER UPDATE OR DELETE ON "user_role_assignments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_superadmin_remains();

-- ── login_attempts (append-only) ─────────────────────────────────────────────

-- Feeds lockout back-off and the failed-admin-login alert. If it could be
-- edited, it would be worthless as evidence.
CREATE OR REPLACE FUNCTION reject_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION
    'Table % is append-only; rows cannot be updated or deleted', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER login_attempts_append_only
  BEFORE UPDATE OR DELETE ON "login_attempts"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
