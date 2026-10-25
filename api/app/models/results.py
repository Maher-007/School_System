"""Assessment, marks and results — schema §13.

Three rules shape these tables, and the database enforces all three:

  1. WEIGHTINGS ARE DATA. "CA 30% + Exam 70%" is a JHS convention; a
     University course may be 20/20/60. A deferrable trigger requires an
     ACTIVE scheme's weights to sum to 100, checked at commit.
  2. GRADING SCALES ARE IMMUTABLE ONCE USED. A trigger refuses band changes on
     a scale results point at; changes create a new version instead.
  3. BANDS HAVE A LOWER BOUND ONLY, so there is no gap at 79.5 that awards
     nobody a grade. A trigger refuses to activate a scale without a band at 0.

``marks`` writes its own history: a trigger appends to ``mark_revisions`` on
every change, and that table is append-only.
"""

from __future__ import annotations

import datetime as dt
import decimal
import uuid

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Numeric, SmallInteger, Text
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    AmendmentStatus,
    ComponentGroup,
    ConfigStatus,
    GradingScaleType,
    MarkSpecialCode,
    ResultStatus,
)


class GradingScale(Base):
    __tablename__ = "grading_scales"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    name: Mapped[str] = mapped_column(Text)
    level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    scale_type: Mapped[GradingScaleType] = mapped_column(
        pg_enum(GradingScaleType, "grading_scale_type")
    )
    version: Mapped[int] = mapped_column(SmallInteger, default=1)
    supersedes_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    pass_mark: Mapped[decimal.Decimal] = mapped_column(Numeric(5, 2))
    score_decimals: Mapped[int] = mapped_column(SmallInteger, default=0)
    status: Mapped[ConfigStatus] = mapped_column(pg_enum(ConfigStatus, "config_status"))
    description: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))


class GradingScaleBand(Base):
    __tablename__ = "grading_scale_bands"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    grading_scale_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("grading_scales.id"))
    # Half of a composite foreign key to the scale, so a band cannot claim a
    # different type from the scale it sits on. Always copied from the scale.
    scale_type: Mapped[GradingScaleType] = mapped_column(
        pg_enum(GradingScaleType, "grading_scale_type")
    )
    min_score: Mapped[decimal.Decimal] = mapped_column(Numeric(5, 2))
    grade_label: Mapped[str] = mapped_column(Text)
    grade_point: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 2))
    interpretation: Mapped[str | None] = mapped_column(Text)
    is_pass: Mapped[bool] = mapped_column(Boolean)
    sort_order: Mapped[int] = mapped_column(SmallInteger)


class AssessmentScheme(Base):
    __tablename__ = "assessment_schemes"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    name: Mapped[str] = mapped_column(Text)
    level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    course_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[ConfigStatus] = mapped_column(pg_enum(ConfigStatus, "config_status"))
    # Set by trigger on the first mark, after which the weights cannot move.
    locked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class AssessmentComponent(Base):
    __tablename__ = "assessment_components"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    assessment_scheme_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("assessment_schemes.id"))
    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    component_group: Mapped[ComponentGroup] = mapped_column(
        pg_enum(ComponentGroup, "component_group")
    )
    weight_percent: Mapped[decimal.Decimal] = mapped_column(Numeric(5, 2))
    max_raw_score: Mapped[decimal.Decimal] = mapped_column(Numeric(6, 2))
    is_required: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(SmallInteger)


class Mark(Base):
    """A score OR a special code, never both and never neither (CHECK)."""

    __tablename__ = "marks"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    course_enrollment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_enrollments.id"))
    assessment_component_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("assessment_components.id")
    )
    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))

    raw_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    special_code: Mapped[MarkSpecialCode | None] = mapped_column(
        pg_enum(MarkSpecialCode, "mark_special_code")
    )

    entered_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    # Read by the revision trigger as "who changed it".
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    version: Mapped[int] = mapped_column(Integer, default=1)


class CourseResult(Base):
    """The draft layer: recomputed on every mark write, invisible to parents.

    What a parent eventually reads is the report card, a snapshot taken at
    publication. Publishing LOCKS these rows by trigger.
    """

    __tablename__ = "course_results"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    course_enrollment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_enrollments.id"))
    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))

    total_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    grading_scale_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    grading_scale_band_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    grade_label: Mapped[str | None] = mapped_column(Text)
    grade_point: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 2))
    credit_hours: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 1))
    quality_points: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    is_pass: Mapped[bool | None] = mapped_column(Boolean)

    position: Mapped[int | None] = mapped_column(Integer)
    position_tied: Mapped[bool] = mapped_column(Boolean, default=False)
    teacher_remark: Mapped[str | None] = mapped_column(Text)

    status: Mapped[ResultStatus] = mapped_column(
        pg_enum(ResultStatus, "result_status"), default=ResultStatus.IN_PROGRESS
    )
    computed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    submitted_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    submitted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    locked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    version: Mapped[int] = mapped_column(Integer, default=1)


class GradeAmendment(Base):
    """A change to a mark after its report card was published.

    Two different people (CHECK), a reason (CHECK), and a fresh step-up for
    the approver. Applying one reissues the card as a new version; the
    triggers that lock published marks, results and card lines let an
    APPROVED amendment through, and only for exactly the change it names.
    """

    __tablename__ = "grade_amendments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    course_result_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_results.id"))
    report_card_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("report_cards.id"))
    assessment_component_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("assessment_components.id")
    )

    old_raw_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    new_raw_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    old_special_code: Mapped[MarkSpecialCode | None] = mapped_column(
        pg_enum(MarkSpecialCode, "mark_special_code")
    )
    new_special_code: Mapped[MarkSpecialCode | None] = mapped_column(
        pg_enum(MarkSpecialCode, "mark_special_code")
    )
    old_total: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    new_total: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    old_grade_label: Mapped[str | None] = mapped_column(Text)
    new_grade_label: Mapped[str | None] = mapped_column(Text)

    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[AmendmentStatus] = mapped_column(pg_enum(AmendmentStatus, "amendment_status"))

    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    approved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejected_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    rejected_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejection_reason: Mapped[str | None] = mapped_column(Text)
    applied_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    report_card_version: Mapped[int | None] = mapped_column(Integer)
