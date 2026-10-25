"""Terminal reports — schema §14.

THE REPORT CARD IS A SNAPSHOT, NOT A VIEW. Everything a card says is copied
into it at build time — subject name, teacher name, score, grade, class
average — so a course renamed next year or a teacher who leaves cannot rewrite
a report a parent read last term.

Triggers do the enforcement: lines may change only while their card is DRAFT,
a published card is frozen, publishing locks the results behind it, and
sign-offs are append-only.
"""

from __future__ import annotations

import datetime as dt
import decimal
import uuid

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, Integer, Numeric, SmallInteger, Text
from sqlalchemy.dialects.postgresql import JSONB, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    BatchStatus,
    ComponentGroup,
    MarkSpecialCode,
    PeriodType,
    PromotionDecision,
    ReportStatus,
    SignoffRole,
)


class ReportCardBatch(Base):
    """Every card for one class in one term, moved through review together."""

    __tablename__ = "report_card_batches"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    class_group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("class_groups.id"))
    status: Mapped[BatchStatus] = mapped_column(pg_enum(BatchStatus, "batch_status"))
    student_count: Mapped[int] = mapped_column(Integer, default=0)

    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    reviewed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    published_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    published_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class ReportCard(Base):
    """One pupil, one term.

    A TERM card carries an average and a class position; a SEMESTER card
    carries a GPA and a CGPA. CHECK constraints refuse a card that mixes them.
    """

    __tablename__ = "report_cards"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    # These three feed a composite foreign key to the period, so a card cannot
    # claim another level's term. Always copied from the period.
    academic_period_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    level_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    period_type: Mapped[PeriodType] = mapped_column(pg_enum(PeriodType, "period_type"))

    class_group_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    batch_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    status: Mapped[ReportStatus] = mapped_column(pg_enum(ReportStatus, "report_status"))
    version: Mapped[int] = mapped_column(Integer, default=1)

    subjects_count: Mapped[int] = mapped_column(SmallInteger, default=0)
    total_score_sum: Mapped[decimal.Decimal | None] = mapped_column(Numeric(7, 2))
    overall_average: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    overall_position: Mapped[int | None] = mapped_column(Integer)
    position_tied: Mapped[bool] = mapped_column(Boolean, default=False)
    class_size: Mapped[int | None] = mapped_column(Integer)

    semester_credits_attempted: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 1))
    semester_credits_earned: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 1))
    semester_quality_points: Mapped[decimal.Decimal | None] = mapped_column(Numeric(7, 2))
    semester_gpa: Mapped[decimal.Decimal | None] = mapped_column(Numeric(4, 2))
    cumulative_credits: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 1))
    cumulative_quality_points: Mapped[decimal.Decimal | None] = mapped_column(Numeric(8, 2))
    cgpa: Mapped[decimal.Decimal | None] = mapped_column(Numeric(4, 2))

    attendance_sessions_recorded: Mapped[int | None] = mapped_column(Integer)
    attendance_sessions_present: Mapped[int | None] = mapped_column(Integer)
    attendance_rate: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    days_school_open: Mapped[int | None] = mapped_column(SmallInteger)
    days_present: Mapped[int | None] = mapped_column(SmallInteger)

    conduct: Mapped[str | None] = mapped_column(Text)
    attitude: Mapped[str | None] = mapped_column(Text)
    interest: Mapped[str | None] = mapped_column(Text)
    class_teacher_remark: Mapped[str | None] = mapped_column(Text)
    head_remark: Mapped[str | None] = mapped_column(Text)

    promotion_decision: Mapped[PromotionDecision | None] = mapped_column(
        pg_enum(PromotionDecision, "promotion_decision")
    )
    next_period_begins_on: Mapped[dt.date | None] = mapped_column(Date)

    reviewed_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    reviewed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    published_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    published_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    withdrawn_reason: Mapped[str | None] = mapped_column(Text)


class ReportCardLine(Base):
    """One subject on a card, copied rather than referenced."""

    __tablename__ = "report_card_lines"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    report_card_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("report_cards.id"))
    course_result_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_results.id"))
    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id"))

    course_code: Mapped[str] = mapped_column(Text)
    course_name: Mapped[str] = mapped_column(Text)
    teacher_name: Mapped[str | None] = mapped_column(Text)

    credit_hours: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 1))
    total_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    grade_label: Mapped[str | None] = mapped_column(Text)
    grade_point: Mapped[decimal.Decimal | None] = mapped_column(Numeric(3, 2))
    quality_points: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    is_pass: Mapped[bool | None] = mapped_column(Boolean)

    position: Mapped[int | None] = mapped_column(Integer)
    position_tied: Mapped[bool] = mapped_column(Boolean, default=False)
    class_size: Mapped[int] = mapped_column(Integer)
    class_average: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    class_highest: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))

    subject_attendance_rate: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))
    teacher_remark: Mapped[str | None] = mapped_column(Text)
    sort_order: Mapped[int] = mapped_column(SmallInteger)


class ReportCardLineComponent(Base):
    """How a subject's total was made up, frozen with the card."""

    __tablename__ = "report_card_line_components"

    id: Mapped[uuid.UUID] = uuid_pk()
    report_card_line_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("report_card_lines.id"))

    component_code: Mapped[str] = mapped_column(Text)
    component_name: Mapped[str] = mapped_column(Text)
    component_group: Mapped[ComponentGroup] = mapped_column(
        pg_enum(ComponentGroup, "component_group")
    )
    weight_percent: Mapped[decimal.Decimal] = mapped_column(Numeric(5, 2))
    max_raw_score: Mapped[decimal.Decimal] = mapped_column(Numeric(6, 2))
    raw_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(6, 2))
    special_code: Mapped[MarkSpecialCode | None] = mapped_column(
        pg_enum(MarkSpecialCode, "mark_special_code")
    )
    weighted_score: Mapped[decimal.Decimal | None] = mapped_column(Numeric(5, 2))


class ReportCardSignoff(Base):
    """Append-only by trigger. A signature that could be edited is not one."""

    __tablename__ = "report_card_signoffs"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    report_card_batch_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("report_card_batches.id")
    )
    report_card_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("report_cards.id"))
    signer_role: Mapped[SignoffRole] = mapped_column(pg_enum(SignoffRole, "signoff_role"))
    signer_user_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    remark: Mapped[str | None] = mapped_column(Text)


class ReportCardRevision(Base):
    """A superseded version of a published card, kept whole. Append-only.

    Written BEFORE the card is reissued: the freeze trigger refuses a higher
    version unless the old one is already here.
    """

    __tablename__ = "report_card_revisions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    report_card_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("report_cards.id"))
    version: Mapped[int] = mapped_column(Integer)
    snapshot: Mapped[dict] = mapped_column(JSONB)
    originally_published_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    superseded_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    reason: Mapped[str] = mapped_column(Text)
