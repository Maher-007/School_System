"""Timetable request and response shapes — 02-api-surface.md §12, stage T1.

Times are "HH:MM" on the wire; days are ISO (1 is Monday). A placement is
asked for by its first bell slot: the lesson then covers as many teaching
slots as the subject's session length (2 for a double period).
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Strict = ConfigDict(extra="forbid", populate_by_name=True)
Out = ConfigDict(populate_by_name=True)
Day = int
RoomKind = Literal[
    "CLASSROOM", "LECTURE_HALL", "SCIENCE_LAB", "ICT_LAB", "LIBRARY", "AUDITORIUM", "WORKSHOP", "SPORTS_FACILITY", "EXAM_HALL", "OTHER"
]


# ── Rooms ───────────────────────────────────────────────────────────────────


class RoomOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    code: str
    name: str
    building: str | None
    room_type: str = Field(serialization_alias="roomType")
    capacity: int
    exam_capacity: int | None = Field(serialization_alias="examCapacity")
    is_shared_space: bool = Field(serialization_alias="isSharedSpace")
    restricted_level_id: uuid.UUID | None = Field(serialization_alias="restrictedLevelId")
    is_active: bool = Field(serialization_alias="isActive")


class CreateRoom(BaseModel):
    model_config = Strict
    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=2, max_length=80)
    building: str | None = Field(default=None, max_length=80)
    room_type: RoomKind = Field(alias="roomType")
    capacity: int = Field(ge=1, le=2000)
    exam_capacity: int | None = Field(default=None, alias="examCapacity", ge=1, le=2000)
    is_shared_space: bool = Field(default=False, alias="isSharedSpace")
    restricted_level_id: uuid.UUID | None = Field(default=None, alias="restrictedLevelId")

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()


class UpdateRoom(BaseModel):
    model_config = Strict
    name: str | None = Field(default=None, min_length=2, max_length=80)
    building: str | None = Field(default=None, max_length=80)
    room_type: RoomKind | None = Field(default=None, alias="roomType")
    capacity: int | None = Field(default=None, ge=1, le=2000)
    is_shared_space: bool | None = Field(default=None, alias="isSharedSpace")
    is_active: bool | None = Field(default=None, alias="isActive")

    @model_validator(mode="after")
    def _something(self) -> "UpdateRoom":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


# ── Bell schedules ──────────────────────────────────────────────────────────

SlotKind = Literal["TEACHING", "BREAK", "ASSEMBLY", "LUNCH", "OTHER"]


class SlotIn(BaseModel):
    model_config = Strict
    day_of_week: Day = Field(alias="dayOfWeek", ge=1, le=7)
    start_time: dt.time = Field(alias="startTime")
    end_time: dt.time = Field(alias="endTime")
    slot_type: SlotKind = Field(alias="slotType")
    label: str | None = Field(default=None, max_length=40)

    @model_validator(mode="after")
    def _forwards(self) -> "SlotIn":
        if self.end_time <= self.start_time:
            raise ValueError("A slot must end after it starts.")
        return self


class SlotOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    day_of_week: Day = Field(serialization_alias="dayOfWeek")
    slot_index: int = Field(serialization_alias="slotIndex")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    slot_type: str = Field(serialization_alias="slotType")
    label: str | None


class BellScheduleOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    level_id: uuid.UUID = Field(serialization_alias="levelId")
    name: str
    is_default: bool = Field(serialization_alias="isDefault")
    #: A timetable uses it, so its slots can no longer be replaced.
    in_use: bool = Field(serialization_alias="inUse")
    slots: list[SlotOut]


class CreateBellSchedule(BaseModel):
    model_config = Strict
    level_id: uuid.UUID = Field(alias="levelId")
    name: str = Field(min_length=2, max_length=80)
    is_default: bool = Field(default=False, alias="isDefault")
    slots: list[SlotIn] = Field(min_length=1, max_length=120)


class UpdateBellSchedule(BaseModel):
    model_config = Strict
    name: str | None = Field(default=None, min_length=2, max_length=80)
    is_default: bool | None = Field(default=None, alias="isDefault")
    #: The whole day plan again; refused once a timetable uses the schedule.
    slots: list[SlotIn] | None = Field(default=None, min_length=1, max_length=120)

    @model_validator(mode="after")
    def _something(self) -> "UpdateBellSchedule":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


# ── An offering, for the timetable ──────────────────────────────────────────


class OfferingTimetabling(BaseModel):
    """What a subject needs from the timetable. Every field optional."""

    model_config = Strict
    periods_per_week: int | None = Field(default=None, alias="periodsPerWeek", ge=1, le=40)
    #: Bell slots per lesson: 2 is a double period.
    session_length: int | None = Field(default=None, alias="sessionLength", ge=1, le=4)
    required_room_type: RoomKind | None = Field(default=None, alias="requiredRoomType")
    preferred_room_id: uuid.UUID | None = Field(default=None, alias="preferredRoomId")
    #: Parallel electives (A18): offerings sharing a code may run at the same time for one class.
    option_block_code: str | None = Field(default=None, alias="optionBlockCode", max_length=16)
    #: The classes it is for. JHS/SHS: exactly one.
    class_group_ids: list[uuid.UUID] | None = Field(default=None, alias="classGroupIds", max_length=40)

    @field_validator("option_block_code")
    @classmethod
    def _block(cls, value: str | None) -> str | None:
        return value.strip().upper() or None if value is not None else None

    @model_validator(mode="after")
    def _something(self) -> "OfferingTimetabling":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


class OfferingTimetablingOut(BaseModel):
    model_config = Out
    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    periods_per_week: int = Field(serialization_alias="periodsPerWeek")
    session_length: int = Field(serialization_alias="sessionLength")
    required_room_type: str | None = Field(serialization_alias="requiredRoomType")
    preferred_room_id: uuid.UUID | None = Field(serialization_alias="preferredRoomId")
    option_block_code: str | None = Field(serialization_alias="optionBlockCode")
    class_group_ids: list[uuid.UUID] = Field(serialization_alias="classGroupIds")


# ── Teachers' own constraints ───────────────────────────────────────────────


class UnavailabilityIn(BaseModel):
    model_config = Strict
    academic_period_id: uuid.UUID | None = Field(default=None, alias="academicPeriodId")
    day_of_week: Day = Field(alias="dayOfWeek", ge=1, le=7)
    start_time: dt.time = Field(alias="startTime")
    end_time: dt.time = Field(alias="endTime")
    #: UNAVAILABLE: never then. PREFER_NOT: only if need be.
    kind: Literal["UNAVAILABLE", "PREFER_NOT"]
    reason: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def _forwards(self) -> "UnavailabilityIn":
        if self.end_time <= self.start_time:
            raise ValueError("A time must end after it starts.")
        return self


class ReplaceUnavailability(BaseModel):
    model_config = Strict
    items: list[UnavailabilityIn] = Field(max_length=60)


class UnavailabilityOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    academic_period_id: uuid.UUID | None = Field(serialization_alias="academicPeriodId")
    day_of_week: Day = Field(serialization_alias="dayOfWeek")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    kind: str
    reason: str | None


# ── The timetable ───────────────────────────────────────────────────────────


class Named(BaseModel):
    model_config = Out
    id: uuid.UUID
    name: str


class EntryOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    course_name: str = Field(serialization_alias="courseName")
    course_code: str = Field(serialization_alias="courseCode")
    class_groups: list[Named] = Field(serialization_alias="classGroups")
    teachers: list[Named]
    day_of_week: Day = Field(serialization_alias="dayOfWeek")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    bell_slot_id: uuid.UUID | None = Field(serialization_alias="bellSlotId")
    room: Named | None
    is_locked: bool = Field(serialization_alias="isLocked")
    source: str
    notes: str | None
    #: Send back when moving it: someone else's change in between is refused.
    version: int
    #: The dates it runs, when not the whole term: a timetable applied after
    #: the term began ends the old lessons the day before the new ones start.
    valid_from: dt.date | None = Field(default=None, serialization_alias="validFrom")
    valid_to: dt.date | None = Field(default=None, serialization_alias="validTo")


class OfferingToPlace(BaseModel):
    """A subject the timetable has to hold, and how much of it is placed."""

    model_config = Out
    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    course_name: str = Field(serialization_alias="courseName")
    course_code: str = Field(serialization_alias="courseCode")
    section_code: str = Field(serialization_alias="sectionCode")
    class_groups: list[Named] = Field(serialization_alias="classGroups")
    teachers: list[Named]
    periods_per_week: int = Field(serialization_alias="periodsPerWeek")
    session_length: int = Field(serialization_alias="sessionLength")
    #: Bell slots placed so far, against periodsPerWeek.
    placed: int
    required_room_type: str | None = Field(serialization_alias="requiredRoomType")
    preferred_room_id: uuid.UUID | None = Field(serialization_alias="preferredRoomId")
    option_block_code: str | None = Field(serialization_alias="optionBlockCode")


class TimetableOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    academic_period_id: uuid.UUID = Field(serialization_alias="academicPeriodId")
    period_name: str = Field(serialization_alias="periodName")
    level_id: uuid.UUID = Field(serialization_alias="levelId")
    status: str
    current_version: int = Field(serialization_alias="currentVersion")
    has_unpublished_changes: bool = Field(serialization_alias="hasUnpublishedChanges")
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")
    bell_schedule: BellScheduleOut = Field(serialization_alias="bellSchedule")
    entries: list[EntryOut]
    offerings: list[OfferingToPlace]


class StartTimetable(BaseModel):
    model_config = Strict
    academic_period_id: uuid.UUID = Field(alias="academicPeriodId")
    #: Leave out for the level's default schedule.
    bell_schedule_id: uuid.UUID | None = Field(default=None, alias="bellScheduleId")


class PlaceEntry(BaseModel):
    model_config = Strict
    course_offering_id: uuid.UUID = Field(alias="courseOfferingId")
    #: The first bell slot; the day is the slot's.
    start_slot_id: uuid.UUID = Field(alias="startSlotId")
    room_id: uuid.UUID | None = Field(default=None, alias="roomId")
    notes: str | None = Field(default=None, max_length=200)
    #: Checking a move: the lesson being moved, so it does not clash with itself.
    except_entry_id: uuid.UUID | None = Field(default=None, alias="exceptEntryId")


class MoveEntry(BaseModel):
    model_config = Strict
    start_slot_id: uuid.UUID | None = Field(default=None, alias="startSlotId")
    room_id: uuid.UUID | None = Field(default=None, alias="roomId")
    #: True to take the lesson out of any room.
    clear_room: bool = Field(default=False, alias="clearRoom")
    notes: str | None = Field(default=None, max_length=200)
    version: int = Field(ge=1)


class EntryRef(BaseModel):
    model_config = Strict
    entry_id: uuid.UUID = Field(alias="entryId")
    version: int = Field(ge=1)


class SwapEntries(BaseModel):
    """Each lesson takes the other's place, in one go."""

    model_config = Strict
    first: EntryRef
    second: EntryRef


class LockEntry(BaseModel):
    model_config = Strict
    locked: bool


class ConflictResource(BaseModel):
    model_config = Out
    kind: Literal["TEACHER", "ROOM", "CLASS_GROUP", "OFFERING"]
    id: uuid.UUID | None
    name: str


class ConflictExisting(BaseModel):
    model_config = Out
    entry_id: uuid.UUID = Field(serialization_alias="entryId")
    class_group: str | None = Field(serialization_alias="classGroup")
    course: str
    day: str
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")


class Conflict(BaseModel):
    """API §4.4. Blocks the write."""

    model_config = Out
    type: str
    resource: ConflictResource
    existing: ConflictExisting | None = None
    message: str


class SoftWarning(BaseModel):
    """Informs, does not block: a teacher's PREFER_NOT, a subject twice a day."""

    model_config = Out
    type: str
    message: str


class ValidationOut(BaseModel):
    model_config = Out
    ok: bool
    conflicts: list[Conflict]
    warnings: list[SoftWarning]


class PlacedOut(BaseModel):
    model_config = Out
    entry: EntryOut
    warnings: list[SoftWarning]


class Publish(BaseModel):
    model_config = Strict
    change_summary: str | None = Field(default=None, alias="changeSummary", max_length=300)


class VersionOut(BaseModel):
    model_config = Out
    version: int
    published_at: dt.datetime = Field(serialization_alias="publishedAt")
    published_by_name: str = Field(serialization_alias="publishedByName")
    change_summary: str | None = Field(serialization_alias="changeSummary")
    lessons: int


class Lesson(BaseModel):
    """One lesson as somebody's own timetable shows it."""

    model_config = Out
    day_of_week: Day = Field(serialization_alias="dayOfWeek")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    course_name: str = Field(serialization_alias="courseName")
    course_code: str = Field(serialization_alias="courseCode")
    class_groups: list[str] = Field(serialization_alias="classGroups")
    teachers: list[str]
    room: str | None


class OwnTimetableOut(BaseModel):
    """The published timetable, for one teacher or pupil. Empty until published."""

    model_config = Out
    period_name: str | None = Field(serialization_alias="periodName")
    version: int | None
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")
    lessons: list[Lesson]


# ── Generation (stage T2) ───────────────────────────────────────────────────


class StartRun(BaseModel):
    """FULL: every subject of the term. Otherwise only the classes, teachers or
    subjects named; everything else stays where it is and is worked around."""

    model_config = Strict
    timetable_id: uuid.UUID = Field(alias="timetableId")
    scope: Literal["FULL", "CLASS_GROUPS", "TEACHERS", "OFFERINGS"] = "FULL"
    scope_ids: list[uuid.UUID] = Field(default_factory=list, alias="scopeIds", max_length=200)
    #: How long to keep looking for a better timetable.
    time_limit_seconds: int = Field(default=8, alias="timeLimitSeconds", ge=1, le=60)
    #: Most periods a teacher should have in a day (soft).
    max_periods_per_day: int = Field(default=6, alias="maxPeriodsPerDay", ge=1, le=16)
    seed: int | None = Field(default=None, ge=0, le=1_000_000)

    @model_validator(mode="after")
    def _scope_named(self) -> "StartRun":
        if (self.scope == "FULL") != (not self.scope_ids):
            raise ValueError("A full run names nothing; a partial run names its classes, teachers or subjects.")
        return self


class ProposedLesson(BaseModel):
    model_config = Out
    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    course_name: str = Field(serialization_alias="courseName")
    class_groups: list[Named] = Field(serialization_alias="classGroups")
    teachers: list[Named]
    day_of_week: Day = Field(serialization_alias="dayOfWeek")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    start_slot_id: uuid.UUID = Field(serialization_alias="startSlotId")
    room: Named | None


class UnplacedLesson(BaseModel):
    model_config = Out
    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    course_name: str = Field(serialization_alias="courseName")
    class_groups: list[Named] = Field(serialization_alias="classGroups")
    #: Periods long: 2 is a double.
    length: int
    #: TEACHER_BUSY, CLASS_BUSY, TEACHER_UNAVAILABLE, NO_ROOM, WEEK_FULL, NO_SLOTS
    reason: str
    message: str


class RunMetrics(BaseModel):
    model_config = Out
    lessons: int
    placed: int
    penalty: float
    attempts: int
    duration_ms: int = Field(serialization_alias="durationMs")


class RunOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    timetable_id: uuid.UUID = Field(serialization_alias="timetableId")
    #: The term: ``GET /timetables/{academicPeriodId}`` for its bell schedule.
    academic_period_id: uuid.UUID = Field(serialization_alias="academicPeriodId")
    scope: str
    scope_ids: list[uuid.UUID] = Field(serialization_alias="scopeIds")
    #: QUEUED and RUNNING: ask again shortly. SUCCEEDED: all placed. PARTIAL: some could not be.
    status: str
    proposal: list[ProposedLesson]
    unplaced: list[UnplacedLesson]
    warnings: list[SoftWarning]
    metrics: RunMetrics | None
    #: Lessons now on the timetable (in scope) that applying would replace.
    replaces: int
    requested_by_name: str = Field(serialization_alias="requestedByName")
    created_at: dt.datetime = Field(serialization_alias="createdAt")
    finished_at: dt.datetime | None = Field(serialization_alias="finishedAt")
    applied_at: dt.datetime | None = Field(serialization_alias="appliedAt")
    applies_from: dt.date | None = Field(serialization_alias="appliesFrom")
    error: str | None


class RunSummary(BaseModel):
    model_config = Out
    id: uuid.UUID
    scope: str
    status: str
    created_at: dt.datetime = Field(serialization_alias="createdAt")
    requested_by_name: str = Field(serialization_alias="requestedByName")
    placed: int | None
    lessons: int | None


class ApplyRun(BaseModel):
    """Applies the run's whole proposal, for the scope it was made for."""

    model_config = Strict
    #: Once the term has started: lessons change from this date; the ones before
    #: it are kept as they were, for the registers already taken. Defaults to today.
    applies_from: dt.date | None = Field(default=None, alias="appliesFrom")


class AppliedOut(BaseModel):
    model_config = Out
    placed: int
    #: Taken off (the term had not started) or ended the day before (it had).
    replaced: int
    #: None: from the start of the term.
    applies_from: dt.date | None = Field(serialization_alias="appliesFrom")
