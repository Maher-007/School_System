"""The academic calendar — schema §8.

Events (a mid-term break, a sports day) and Ghana's public holidays. Which
days have no lessons is not stored here: the ``non_instructional_days`` view
works it out from both, so it can never disagree with them.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, Date, DateTime, ForeignKey, SmallInteger, Text, Time
from sqlalchemy.dialects.postgresql import ARRAY, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    CalendarEventStatus,
    CalendarVisibility,
    HolidayOccurrenceStatus,
    HolidayRuleType,
    HolidaySource,
    WeekendSubstitution,
)


class CalendarEventType(Base):
    """Whether an event stops lessons or exams is decided by its type."""

    __tablename__ = "calendar_event_types"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    code: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    colour_token: Mapped[str] = mapped_column(Text)
    icon: Mapped[str] = mapped_column(Text)
    blocks_classes: Mapped[bool] = mapped_column(Boolean, default=False)
    blocks_exams: Mapped[bool] = mapped_column(Boolean, default=False)
    default_visibility: Mapped[CalendarVisibility] = mapped_column(pg_enum(CalendarVisibility, "calendar_visibility"))
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)


class CalendarEvent(Base):
    __tablename__ = "calendar_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    event_type_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("calendar_event_types.id"))
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    # Null: every level.
    level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    academic_year_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    academic_period_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    start_date: Mapped[dt.date] = mapped_column(Date)
    end_date: Mapped[dt.date] = mapped_column(Date)
    all_day: Mapped[bool] = mapped_column(Boolean, default=True)
    start_time: Mapped[dt.time | None] = mapped_column(Time)
    end_time: Mapped[dt.time | None] = mapped_column(Time)
    location: Mapped[str | None] = mapped_column(Text)
    visibility: Mapped[CalendarVisibility] = mapped_column(pg_enum(CalendarVisibility, "calendar_visibility"))
    status: Mapped[CalendarEventStatus] = mapped_column(
        pg_enum(CalendarEventStatus, "calendar_event_status"), default=CalendarEventStatus.DRAFT
    )
    # Null: as the type says.
    blocks_classes_override: Mapped[bool | None] = mapped_column(Boolean)
    blocks_exams_override: Mapped[bool | None] = mapped_column(Boolean)
    reminder_days_before: Mapped[list[int]] = mapped_column(ARRAY(SmallInteger), default=list)
    created_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    published_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))


class PublicHolidayRule(Base):
    """How a holiday's date is worked out, for the years the rule is law."""

    __tablename__ = "public_holiday_rules"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    code: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    rule_type: Mapped[HolidayRuleType] = mapped_column(pg_enum(HolidayRuleType, "holiday_rule_type"))
    month: Mapped[int | None] = mapped_column(SmallInteger)
    day: Mapped[int | None] = mapped_column(SmallInteger)
    weekday: Mapped[int | None] = mapped_column(SmallInteger)
    nth: Mapped[int | None] = mapped_column(SmallInteger)
    easter_offset_days: Mapped[int | None] = mapped_column(SmallInteger)
    weekend_substitution: Mapped[WeekendSubstitution] = mapped_column(
        pg_enum(WeekendSubstitution, "weekend_substitution"), default=WeekendSubstitution.NONE
    )
    midweek_relocation_possible: Mapped[bool] = mapped_column(Boolean, default=False)
    effective_from_year: Mapped[int] = mapped_column(SmallInteger)
    effective_to_year: Mapped[int | None] = mapped_column(SmallInteger)
    legal_reference: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class PublicHolidayOccurrence(Base):
    """One holiday in one year: its own date, and the day off."""

    __tablename__ = "public_holiday_occurrences"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    # Null: a one-off declared holiday.
    rule_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("public_holiday_rules.id"))
    year: Mapped[int] = mapped_column(SmallInteger)
    name: Mapped[str] = mapped_column(Text)
    actual_date: Mapped[dt.date] = mapped_column(Date)
    observed_date: Mapped[dt.date] = mapped_column(Date)
    status: Mapped[HolidayOccurrenceStatus] = mapped_column(pg_enum(HolidayOccurrenceStatus, "holiday_occurrence_status"))
    source: Mapped[HolidaySource] = mapped_column(pg_enum(HolidaySource, "holiday_source"))
    # Working the year out again leaves it as it is.
    admin_modified: Mapped[bool] = mapped_column(Boolean, default=False)
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    confirmed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str | None] = mapped_column(Text)
