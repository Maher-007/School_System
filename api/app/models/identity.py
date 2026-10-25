"""Identity, sessions and RBAC — schema §4 and §5.

These map onto tables the SQL migrations already created, triggers and all.
Nothing here defines a table: the constraints that matter live in Postgres and
came across from the Prisma project unchanged.

Two things are worth knowing before reading:

  * ``mobile_e164`` and ``email`` are unique only through PARTIAL indexes
    scoped to ``deleted_at IS NULL``. SQLAlchemy cannot express that, and more
    importantly cannot USE it as a lookup key — so every read of a user by
    phone or email is a filtered query, never a ``get``.
  * ``login_attempts`` is append-only by trigger. The model has no update path
    because the database would refuse one.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, INET, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    AccessCondition,
    BaseRole,
    Gender,
    LoginOutcome,
    MfaFactorType,
    ScopeType,
    SessionRevokeReason,
    UserStatus,
)

class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    # citext in the database, so a lookup is already case-insensitive.
    username: Mapped[str | None] = mapped_column(Text)
    email: Mapped[str | None] = mapped_column(Text)
    email_verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    mobile_e164: Mapped[str | None] = mapped_column(Text)
    mobile_verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    landline_e164: Mapped[str | None] = mapped_column(Text)

    password_hash: Mapped[str | None] = mapped_column(Text)
    password_changed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    first_name: Mapped[str] = mapped_column(Text)
    middle_name: Mapped[str | None] = mapped_column(Text)
    last_name: Mapped[str] = mapped_column(Text)
    preferred_name: Mapped[str | None] = mapped_column(Text)
    date_of_birth: Mapped[dt.date | None] = mapped_column()
    gender: Mapped[Gender | None] = mapped_column(pg_enum(Gender, "gender"))
    photo_file_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    status: Mapped[UserStatus] = mapped_column(pg_enum(UserStatus, "user_status"))
    status_reason: Mapped[str | None] = mapped_column(Text)

    failed_login_count: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    last_login_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    # Bumped to invalidate every outstanding access token at once, without
    # having to find and revoke them individually.
    token_version: Mapped[int] = mapped_column(Integer, default=0)

    mfa_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    mfa_grace_until: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    created_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    deleted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    sessions: Mapped[list["AuthSession"]] = relationship(
        back_populates="user", foreign_keys="AuthSession.user_id", lazy="noload"
    )
    role_assignments: Mapped[list["UserRoleAssignment"]] = relationship(
        back_populates="user", foreign_keys="UserRoleAssignment.user_id", lazy="noload"
    )

    @property
    def display_name(self) -> str:
        return self.preferred_name or self.first_name

    @property
    def full_name(self) -> str:
        return f"{self.first_name} {self.last_name}"

    @property
    def is_locked(self) -> bool:
        return self.locked_until is not None and self.locked_until > dt.datetime.now(dt.UTC)


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    last_seen_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))

    ip: Mapped[str] = mapped_column(INET)
    user_agent: Mapped[str] = mapped_column(Text)
    device_label: Mapped[str | None] = mapped_column(Text)
    trusted_device_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    mfa_verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    # Read by the permissions dependency and compared against a ten-minute
    # window. It raises THIS SESSION only — re-confirming in one browser must
    # not raise every session the account has open (§4.1.4).
    step_up_verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    active_role_assignment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoke_reason: Mapped[SessionRevokeReason | None] = mapped_column(
        pg_enum(SessionRevokeReason, "session_revoke_reason")
    )

    user: Mapped[User] = relationship(
        back_populates="sessions", foreign_keys=[user_id], lazy="noload"
    )


class RefreshToken(Base):
    """Rotating refresh tokens, with reuse treated as theft.

    A presented token that has already been used means the chain was copied,
    so the whole session is revoked rather than just that token — the attacker
    and the real user are indistinguishable at that point, and only one of them
    can be allowed to continue.
    """

    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = uuid_pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("auth_sessions.id"))
    # SHA-256 of the presented value. Long and random, so argon2 would buy
    # nothing but latency on the hottest path in the system.
    token_hash: Mapped[bytes] = mapped_column(LargeBinary)
    issued_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.current_timestamp()
    )
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    replaced_by_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class MfaFactor(Base):
    """A second factor. TOTP only, for now: SMS waits on a provider (D4).

    The secret is ENCRYPTED, not hashed, because checking a code means
    computing it from the secret. ``totp_last_used_step`` refuses the same
    30-second code twice, so a code read over someone's shoulder is spent.
    A row with ``verified_at`` unset is an enrolment not yet confirmed: it
    protects nothing and is replaced if enrolment starts again.
    """

    __tablename__ = "mfa_factors"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    type: Mapped[MfaFactorType] = mapped_column(pg_enum(MfaFactorType, "mfa_factor_type"))
    label: Mapped[str] = mapped_column(Text)

    totp_secret_enc: Mapped[bytes | None] = mapped_column(LargeBinary)
    totp_key_version: Mapped[int | None] = mapped_column(Integer)
    totp_last_used_step: Mapped[int | None] = mapped_column(BigInteger)
    phone_e164: Mapped[str | None] = mapped_column(Text)

    verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    disabled_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class MfaRecoveryCode(Base):
    """One-time codes for a lost phone. Stored as peppered HMACs, never as text."""

    __tablename__ = "mfa_recovery_codes"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    #: A new batch invalidates the previous one.
    batch_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    code_hash: Mapped[bytes] = mapped_column(LargeBinary)
    used_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    invalidated_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class TrustedDevice(Base):
    """A browser that may skip the sign-in code for a while.

    Never longer than 30 days, by CHECK constraint. It skips the code at sign-in
    only: a sensitive action still asks for a fresh one.
    """

    __tablename__ = "trusted_devices"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    token_hash: Mapped[bytes] = mapped_column(LargeBinary)
    label: Mapped[str] = mapped_column(Text)
    user_agent: Mapped[str] = mapped_column(Text)
    first_ip: Mapped[str] = mapped_column(INET)
    last_ip: Mapped[str | None] = mapped_column(INET)
    last_used_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class LoginAttempt(Base):
    """Append-only by trigger. If it could be edited it would be worthless."""

    __tablename__ = "login_attempts"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    # The identifier is HASHED, so the table cannot be mined for the phone
    # numbers of people who merely tried to sign in.
    identifier_hash: Mapped[bytes] = mapped_column(LargeBinary)
    user_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    ip: Mapped[str] = mapped_column(INET)
    user_agent: Mapped[str | None] = mapped_column(Text)
    outcome: Mapped[LoginOutcome] = mapped_column(pg_enum(LoginOutcome, "login_outcome"))


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    key: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    base_role: Mapped[BaseRole] = mapped_column(pg_enum(BaseRole, "base_role"))
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    requires_mfa: Mapped[bool] = mapped_column(Boolean)
    allowed_scope_types: Mapped[list[str] | None] = mapped_column(
        ARRAY(String)
    )
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))


class Permission(Base):
    __tablename__ = "permissions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    code: Mapped[str] = mapped_column(Text, unique=True)
    module: Mapped[str] = mapped_column(Text)
    description: Mapped[str] = mapped_column(Text)
    # A GUARD RAIL, enforced by trigger: a permission cannot be granted to a
    # base role not listed here. It is what refuses fees.pay to a superadmin
    # and refunds.approve to a parent.
    allowed_base_roles: Mapped[list[str] | None] = mapped_column(ARRAY(String))
    is_financial: Mapped[bool] = mapped_column(Boolean, default=False)
    requires_step_up: Mapped[bool] = mapped_column(Boolean, default=False)


class RolePermission(Base):
    __tablename__ = "role_permissions"

    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("roles.id"), primary_key=True)
    permission_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("permissions.id"), primary_key=True
    )
    # THE CONDITION THE GRANT CARRIES. The route declares one too, and the
    # dependency requires them to match.
    access_condition: Mapped[AccessCondition] = mapped_column(
        pg_enum(AccessCondition, "access_condition")
    )
    granted_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    granted_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.current_timestamp()
    )

    permission: Mapped[Permission] = relationship(lazy="joined")
    role: Mapped[Role] = relationship(lazy="joined")


class UserRoleAssignment(Base):
    __tablename__ = "user_role_assignments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    role_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("roles.id"))
    scope_type: Mapped[ScopeType] = mapped_column(pg_enum(ScopeType, "scope_type"))
    # Null only for INSTITUTION scope.
    scope_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    granted_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    expires_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    revoke_reason: Mapped[str | None] = mapped_column(Text)

    user: Mapped[User] = relationship(
        back_populates="role_assignments", foreign_keys=[user_id], lazy="noload"
    )
    role: Mapped[Role] = relationship(lazy="joined")

    @property
    def is_live(self) -> bool:
        now = dt.datetime.now(dt.UTC)
        return self.revoked_at is None and (self.expires_at is None or self.expires_at > now)
