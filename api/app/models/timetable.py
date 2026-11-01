"""The class timetable — schema §11.

ONE WORKING TIMETABLE PER TERM. Its entries are weekly lessons; each writes,
by trigger, one booking per teacher, room and class it involves, and an
exclusion constraint on the bookings makes a double booking impossible. This
code checks first so it can say what clashes, in words; the constraint is
the backstop if two people place a lesson at once.

``week_minutes`` and the bookings' ranges are the database's to fill
(``FetchedValue``): minutes into the week, and the dates the lesson runs.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Boolean, Date, DateTime, FetchedValue, ForeignKey, Integer, SmallInteger, Text, Time
from sqlalchemy.dialects.postgresql import ARRAY, DATERANGE, INT4RANGE, JSONB, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    AvailabilityKind,
    BellSlotType,
    EntrySource,
    GenerationScope,
    GenerationStatus,
    RoomType,
    TimetableStatus,
)


class Room(Base):
    __tablename__ = "rooms"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    building: Mapped[str | None] = mapped_column(Text)
    room_type: Mapped[RoomType] = mapped_column(pg_enum(RoomType, "room_type"))
    capacity: Mapped[int] = mapped_column(Integer)
    exam_capacity: Mapped[int | None] = mapped_column(Integer)
    #: Several classes at once (a field): never booked.
    is_shared_space: Mapped[bool] = mapped_column(Boolean, default=False)
    restricted_level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    features: Mapped[list[str]] = mapped_column(ARRAY(Text), default=list)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class CourseOfferingAudience(Base):
    """Which classes an offering is for: what class clashes are checked on."""

    __tablename__ = "course_offering_audiences"

    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"), primary_key=True)
    class_group_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("class_groups.id"), primary_key=True)


class BellSchedule(Base):
    __tablename__ = "bell_schedules"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    level_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("levels.id"))
    name: Mapped[str] = mapped_column(Text)
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    effective_from: Mapped[dt.date | None] = mapped_column(Date)
    effective_to: Mapped[dt.date | None] = mapped_column(Date)


class BellScheduleSlot(Base):
    __tablename__ = "bell_schedule_slots"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    bell_schedule_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bell_schedules.id"))
    #: ISO: 1 is Monday.
    day_of_week: Mapped[int] = mapped_column(SmallInteger)
    slot_index: Mapped[int] = mapped_column(SmallInteger)
    start_time: Mapped[dt.time] = mapped_column(Time)
    end_time: Mapped[dt.time] = mapped_column(Time)
    slot_type: Mapped[BellSlotType] = mapped_column(pg_enum(BellSlotType, "bell_slot_type"))
    label: Mapped[str | None] = mapped_column(Text)


class TeacherUnavailability(Base):
    __tablename__ = "teacher_unavailability"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    teacher_user_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    #: None: every term.
    academic_period_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    day_of_week: Mapped[int] = mapped_column(SmallInteger)
    start_time: Mapped[dt.time] = mapped_column(Time)
    end_time: Mapped[dt.time] = mapped_column(Time)
    kind: Mapped[AvailabilityKind] = mapped_column(pg_enum(AvailabilityKind, "availability_kind"))
    reason: Mapped[str | None] = mapped_column(Text)


class Timetable(Base):
    __tablename__ = "timetables"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    bell_schedule_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("bell_schedules.id"))
    status: Mapped[TimetableStatus] = mapped_column(pg_enum(TimetableStatus, "timetable_status"), default=TimetableStatus.DRAFT)
    current_version: Mapped[int] = mapped_column(Integer, default=0)
    has_unpublished_changes: Mapped[bool] = mapped_column(Boolean, default=False)
    last_validated_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    published_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    # Lessons are dated up to here, from this version (stage T3). A calendar
    # change clears the version, so the days ahead are dated again.
    lessons_dated_through: Mapped[dt.date | None] = mapped_column(Date)
    lessons_dated_version: Mapped[int | None] = mapped_column(Integer)


class TimetableEntry(Base):
    """One weekly lesson."""

    __tablename__ = "timetable_entries"
    # The database fills week_minutes; read it back with RETURNING.
    __mapper_args__ = {"eager_defaults": True}

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    timetable_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("timetables.id"))
    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    day_of_week: Mapped[int] = mapped_column(SmallInteger)
    start_time: Mapped[dt.time] = mapped_column(Time)
    end_time: Mapped[dt.time] = mapped_column(Time)
    week_minutes: Mapped[object] = mapped_column(INT4RANGE, server_default=FetchedValue(), server_onupdate=FetchedValue())
    bell_slot_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    room_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    valid_from: Mapped[dt.date | None] = mapped_column(Date)
    valid_to: Mapped[dt.date | None] = mapped_column(Date)
    is_locked: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[EntrySource] = mapped_column(pg_enum(EntrySource, "entry_source"))
    generation_run_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    version: Mapped[int] = mapped_column(Integer, default=1)


class TimetableResourceBooking(Base):
    """Written by trigger from its entry; never by this code."""

    __tablename__ = "timetable_resource_bookings"

    id: Mapped[uuid.UUID] = uuid_pk()
    timetable_entry_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("timetable_entries.id"))
    resource_type: Mapped[str] = mapped_column(Text)
    resource_id: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    week_minutes: Mapped[object] = mapped_column(INT4RANGE)
    effective_dates: Mapped[object] = mapped_column(DATERANGE)
    parallel_key: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))


class TimetableVersion(Base):
    """APPEND-ONLY. A timetable as published."""

    __tablename__ = "timetable_versions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    timetable_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("timetables.id"))
    version: Mapped[int] = mapped_column(Integer)
    snapshot: Mapped[dict] = mapped_column(JSONB)
    change_summary: Mapped[str | None] = mapped_column(Text)
    pdf_file_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    published_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))


class TimetableGenerationRun(Base):
    """A proposal from the generator. Nothing live changes until it is applied."""

    __tablename__ = "timetable_generation_runs"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    timetable_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("timetables.id"))
    scope: Mapped[GenerationScope] = mapped_column(pg_enum(GenerationScope, "generation_scope"))
    scope_ids: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(PGUUID(as_uuid=True)), default=list)
    status: Mapped[GenerationStatus] = mapped_column(pg_enum(GenerationStatus, "generation_status"), default=GenerationStatus.QUEUED)
    parameters: Mapped[dict] = mapped_column(JSONB, default=dict)
    proposal: Mapped[list | None] = mapped_column(JSONB)
    unplaced: Mapped[list | None] = mapped_column(JSONB)
    warnings: Mapped[list | None] = mapped_column(JSONB)
    metrics: Mapped[dict | None] = mapped_column(JSONB)
    requested_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    started_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    applied_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    applied_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    applies_from: Mapped[dt.date | None] = mapped_column(Date)
    error: Mapped[str | None] = mapped_column(Text)
