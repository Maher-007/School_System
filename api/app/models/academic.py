"""Academic structure — schema §7.

THE ONE IDEA THAT SHAPES ALL OF THIS (§3.1): a LEVEL decides whether its world
runs terms or semesters, and ``period_type`` is carried down through courses,
offerings, sessions and report cards by COMPOSITE foreign keys. In Postgres
that makes "a semester under a JHS level" unrepresentable rather than merely
discouraged.

SQLAlchemy cannot express a composite foreign key as neatly as it expresses a
simple one, and it does not need to: the constraints are already in the
database, created by the SQL migrations. The ``period_type`` columns below are
therefore plain columns here and enforced there. What the application must
never do is SET one from user input — it is always derived from the parent
row, because a caller who could set it could defeat the thing it is for.
"""

from __future__ import annotations

import datetime as dt
import decimal
import uuid

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    Text,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    AcademicYearStatus,
    ClassEnrollmentStatus,
    CourseEnrollmentStatus,
    OfferingStatus,
    OfferingTeacherRole,
    PeriodKind,
    PeriodStatus,
    PeriodType,
    RoomType,
)


class Level(Base):
    """JHS, SHS, University. The root of the terms-versus-semesters decision."""

    __tablename__ = "levels"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    code: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)

    # IMMUTABLE once set, and deliberately absent from every update shape.
    # Composite keys carry it down to report cards, so a change would orphan
    # everything beneath it. The right move is a new level.
    period_type: Mapped[PeriodType] = mapped_column(pg_enum(PeriodType, "period_type"))
    periods_per_year: Mapped[int] = mapped_column(Integer)

    # JHS and SHS print a class position; a University transcript does not.
    show_class_positions: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class AcademicYear(Base):
    """A gist EXCLUSION constraint stops two years overlapping in date range."""

    __tablename__ = "academic_years"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    name: Mapped[str] = mapped_column(Text, unique=True)
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    status: Mapped[AcademicYearStatus] = mapped_column(
        pg_enum(AcademicYearStatus, "academic_year_status")
    )
    # A PARTIAL unique index allows only one row with this set, so "the
    # current year" cannot become ambiguous.
    is_current: Mapped[bool] = mapped_column(Boolean, default=False)


class AcademicPeriod(Base):
    """A term or a semester. Which one is decided by the level, not by this row."""

    __tablename__ = "academic_periods"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    academic_year_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_years.id"))
    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    period_type: Mapped[PeriodType] = mapped_column(pg_enum(PeriodType, "period_type"))
    kind: Mapped[PeriodKind] = mapped_column(pg_enum(PeriodKind, "period_kind"))

    sequence: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(Text)
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)

    registration_opens_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    registration_closes_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    marks_entry_deadline: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    next_period_starts_on: Mapped[dt.date | None] = mapped_column(Date)

    status: Mapped[PeriodStatus] = mapped_column(pg_enum(PeriodStatus, "period_status"))

    level: Mapped[Level] = relationship(lazy="joined")


class Course(Base):
    """The catalogue. An offering snapshots from here rather than pointing at it."""

    __tablename__ = "courses"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    period_type: Mapped[PeriodType] = mapped_column(pg_enum(PeriodType, "period_type"))
    department_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    short_name: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    is_core: Mapped[bool] = mapped_column(Boolean, default=False)

    # Required for semester levels and forbidden for term levels, by CHECK.
    default_credit_hours: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 1))
    default_periods_per_week: Mapped[int] = mapped_column(Integer)
    default_session_length: Mapped[int] = mapped_column(Integer)
    required_room_type: Mapped[RoomType | None] = mapped_column(pg_enum(RoomType, "room_type"))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class YearGroup(Base):
    """JHS 1, SHS 2, Level 100: a year within a level.

    A class group belongs to one, and takes its level from it. UNIQUE
    (level_id, ordinal), so a level cannot have two "first years".
    """

    __tablename__ = "year_groups"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    ordinal: Mapped[int] = mapped_column(Integer)
    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)


class ClassGroup(Base):
    """JHS 2B. The unit a report card batch is built for."""

    __tablename__ = "class_groups"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    academic_year_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_years.id"))
    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    year_group_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    programme_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)

    # A trigger requires this person to be a member of staff. It also grants
    # class-teacher scope, which is why the dependency resolves it live.
    class_teacher_user_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    capacity: Mapped[int | None] = mapped_column(Integer)


class CourseOffering(Base):
    """One subject, one term, one section. Marks and attendance hang off this."""

    __tablename__ = "course_offerings"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    # DERIVED from the period, never accepted from a caller: these two feed the
    # composite keys that stop an offering claiming another level's term.
    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    period_type: Mapped[PeriodType] = mapped_column(pg_enum(PeriodType, "period_type"))
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id"))

    section_code: Mapped[str] = mapped_column(Text, default="A")
    display_name: Mapped[str | None] = mapped_column(Text)
    periods_per_week: Mapped[int] = mapped_column(Integer)
    session_length: Mapped[int] = mapped_column(Integer, default=1)
    # Timetabling: the room it needs, the one it would rather have, and the
    # option block it shares a class's time with (A18).
    required_room_type: Mapped[RoomType | None] = mapped_column(pg_enum(RoomType, "room_type"))
    preferred_room_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    option_block_code: Mapped[str | None] = mapped_column(Text)

    # A SNAPSHOT of the catalogue value, so a later edit to the course never
    # restates a GPA already awarded.
    credit_hours: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 1))
    max_enrollment: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[OfferingStatus] = mapped_column(pg_enum(OfferingStatus, "offering_status"))

    # Snapshots taken when marking is configured. Re-pointing them after marks
    # exist would restate every total computed from the old ones.
    assessment_scheme_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    grading_scale_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    course: Mapped[Course] = relationship(lazy="joined")


class CourseOfferingTeacher(Base):
    """Where ASSIGNED scope comes from.

    History is kept rather than deleted: ``unassigned_at`` ends the rights
    while the record of who taught what survives, which is the only thing that
    can answer a question about a mark entered two terms ago.
    """

    __tablename__ = "course_offering_teachers"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    teacher_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("staff_profiles.user_id"))
    role: Mapped[OfferingTeacherRole] = mapped_column(
        pg_enum(OfferingTeacherRole, "offering_teacher_role")
    )
    can_enter_marks: Mapped[bool] = mapped_column(Boolean, default=True)
    assigned_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    unassigned_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class ClassGroupEnrollment(Base):
    """Which class a pupil is in this year.

    A partial unique index allows only ONE ACTIVE row per pupil per year, so a
    move is a transfer rather than two conflicting truths.
    """

    __tablename__ = "class_group_enrollments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    class_group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("class_groups.id"))
    academic_year_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_years.id"))

    status: Mapped[ClassEnrollmentStatus] = mapped_column(
        pg_enum(ClassEnrollmentStatus, "class_enrollment_status")
    )
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date | None] = mapped_column(Date)
    created_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))


class CourseEnrollment(Base):
    """THE JOIN TABLE.

    Attendance, marks, results, reports and transcripts all reference this row
    rather than the student and course separately, which is what keeps them
    from drifting apart.
    """

    __tablename__ = "course_enrollments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    # Carried for per-period queries and for the "same course twice" rule.
    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id"))

    status: Mapped[CourseEnrollmentStatus] = mapped_column(
        pg_enum(CourseEnrollmentStatus, "course_enrollment_status")
    )
    attempt_number: Mapped[int] = mapped_column(Integer, default=1)

    registered_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    dropped_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    drop_reason: Mapped[str | None] = mapped_column(Text)
