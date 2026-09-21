"""Staff, students and guardians — schema §6.

THE GUARDIAN LINK IS THE MOST SECURITY-SENSITIVE ROW IN THE SYSTEM (§3.5).
It is what decides which child a parent can see, and an over-broad link is not
a bug anyone notices — it just quietly shows one family another family's
child. Every read of it filters on ``status = 'ACTIVE'`` and resolves from
live rows on each request, so revoking a link takes effect on the parent's
next call rather than when their token happens to expire.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base
from app.models.enums import (
    BoardingStatus,
    EmploymentStatus,
    GuardianLinkMethod,
    GuardianLinkStatus,
    GuardianRelationship,
    StaffType,
    StudentStatus,
)
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.identity import User


class StaffProfile(Base):
    """A member of staff. The user_id IS the primary key — one profile each."""

    __tablename__ = "staff_profiles"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    staff_number: Mapped[str] = mapped_column(Text, unique=True)
    staff_type: Mapped[StaffType] = mapped_column(pg_enum(StaffType, "staff_type"))
    job_title: Mapped[str] = mapped_column(Text)
    primary_level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    department_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    employment_status: Mapped[EmploymentStatus] = mapped_column(
        pg_enum(EmploymentStatus, "employment_status")
    )
    employment_start_date: Mapped[dt.date | None] = mapped_column()
    employment_end_date: Mapped[dt.date | None] = mapped_column()

    office_location: Mapped[str | None] = mapped_column(Text)
    work_phone_e164: Mapped[str | None] = mapped_column(Text)
    work_email: Mapped[str | None] = mapped_column(Text)
    max_periods_per_day: Mapped[int | None] = mapped_column(Integer)
    max_periods_per_week: Mapped[int | None] = mapped_column(Integer)

    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user: Mapped[User] = relationship(lazy="joined")


class Student(Base):
    __tablename__ = "students"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), unique=True)
    admission_number: Mapped[str] = mapped_column(Text, unique=True)
    index_number: Mapped[str | None] = mapped_column(Text)

    current_level_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    current_programme_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    admission_date: Mapped[dt.date] = mapped_column()
    expected_completion_date: Mapped[dt.date | None] = mapped_column()
    exit_date: Mapped[dt.date | None] = mapped_column()

    status: Mapped[StudentStatus] = mapped_column(pg_enum(StudentStatus, "student_status"))
    boarding_status: Mapped[BoardingStatus] = mapped_column(
        pg_enum(BoardingStatus, "boarding_status")
    )

    nationality: Mapped[str | None] = mapped_column(Text)
    home_address: Mapped[str | None] = mapped_column(Text)
    previous_school: Mapped[str | None] = mapped_column(Text)

    # Encrypted at rest and behind its own permission. Never selected by the
    # ordinary student read — students.welfare.read is a separate grant for a
    # reason, and a convenient join is how that separation gets lost.
    welfare_notes_enc: Mapped[bytes | None] = mapped_column()
    welfare_key_version: Mapped[int | None] = mapped_column(Integer)

    deleted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship(lazy="joined")


class StudentGuardian(Base):
    """Which adult may see which child.

    ``status`` is checked on every read, not just at link time. A revoked link
    that still resolved would be the single worst failure in this system.
    """

    __tablename__ = "student_guardians"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    guardian_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))

    relationship_type: Mapped[GuardianRelationship] = mapped_column(
        "relationship", pg_enum(GuardianRelationship, "guardian_relationship")
    )
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False)
    receives_academic_notifications: Mapped[bool] = mapped_column(Boolean, default=True)
    receives_financial_notifications: Mapped[bool] = mapped_column(Boolean, default=False)
    can_make_payments: Mapped[bool] = mapped_column(Boolean, default=False)

    status: Mapped[GuardianLinkStatus] = mapped_column(
        pg_enum(GuardianLinkStatus, "guardian_link_status")
    )
    linked_via: Mapped[GuardianLinkMethod] = mapped_column(
        pg_enum(GuardianLinkMethod, "guardian_link_method")
    )

    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    approved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    revoke_reason: Mapped[str | None] = mapped_column(Text)
