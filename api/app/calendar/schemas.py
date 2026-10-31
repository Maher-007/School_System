"""Calendar request and response shapes — 02-api-surface.md §9.

Dates are ISO dates in the school's time zone; times are "HH:MM".
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Strict = ConfigDict(extra="forbid", populate_by_name=True)
Out = ConfigDict(populate_by_name=True)
Visibility = Literal["PUBLIC", "ALL_USERS", "STAFF_ONLY"]

#: The longest event: a long vacation is the most there is.
LONGEST_EVENT_DAYS = 120
#: The longest stretch one request may read.
LONGEST_RANGE_DAYS = 400


def _trimmed(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


# ── Events ──────────────────────────────────────────────────────────────────


class EventTypeOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    code: str
    name: str
    colour_token: str = Field(serialization_alias="colourToken")
    icon: str
    blocks_classes: bool = Field(serialization_alias="blocksClasses")
    blocks_exams: bool = Field(serialization_alias="blocksExams")
    default_visibility: str = Field(serialization_alias="defaultVisibility")


class EventIn(BaseModel):
    """An event. Leave ``blocksClasses``/``blocksExams`` out to go by its type."""

    model_config = Strict
    event_type_id: uuid.UUID = Field(alias="eventTypeId")
    title: str = Field(min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    #: Leave out for every level.
    level_id: uuid.UUID | None = Field(default=None, alias="levelId")
    academic_period_id: uuid.UUID | None = Field(default=None, alias="academicPeriodId")
    start_date: dt.date = Field(alias="startDate")
    end_date: dt.date = Field(alias="endDate")
    all_day: bool = Field(default=True, alias="allDay")
    start_time: dt.time | None = Field(default=None, alias="startTime")
    end_time: dt.time | None = Field(default=None, alias="endTime")
    location: str | None = Field(default=None, max_length=120)
    visibility: Visibility | None = None
    blocks_classes: bool | None = Field(default=None, alias="blocksClasses")
    blocks_exams: bool | None = Field(default=None, alias="blocksExams")

    @field_validator("title", "description", "location")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _trimmed(value)

    @model_validator(mode="after")
    def _shape(self) -> "EventIn":
        _check_dates(self.start_date, self.end_date, self.all_day, self.start_time, self.end_time)
        if not self.title:
            raise ValueError("Give the event a title.")
        return self


class EventChange(BaseModel):
    """Only what is sent changes. ``levelId: null`` makes it for every level;
    ``blocksClasses: null`` puts it back to what its type says."""

    model_config = Strict
    event_type_id: uuid.UUID | None = Field(default=None, alias="eventTypeId")
    title: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    level_id: uuid.UUID | None = Field(default=None, alias="levelId")
    academic_period_id: uuid.UUID | None = Field(default=None, alias="academicPeriodId")
    start_date: dt.date | None = Field(default=None, alias="startDate")
    end_date: dt.date | None = Field(default=None, alias="endDate")
    all_day: bool | None = Field(default=None, alias="allDay")
    start_time: dt.time | None = Field(default=None, alias="startTime")
    end_time: dt.time | None = Field(default=None, alias="endTime")
    location: str | None = Field(default=None, max_length=120)
    visibility: Visibility | None = None
    blocks_classes: bool | None = Field(default=None, alias="blocksClasses")
    blocks_exams: bool | None = Field(default=None, alias="blocksExams")

    @field_validator("title", "description", "location")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _trimmed(value)

    @model_validator(mode="after")
    def _something(self) -> "EventChange":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        for required in ("event_type_id", "title", "start_date", "end_date", "all_day", "visibility"):
            if required in self.model_fields_set and getattr(self, required) is None:
                raise ValueError(f"{required.replace('_id', '').replace('_', ' ').capitalize()} cannot be empty.")
        return self


def _check_dates(start: dt.date, end: dt.date, all_day: bool, start_time: dt.time | None, end_time: dt.time | None) -> None:
    if end < start:
        raise ValueError("The event must end on or after the day it starts.")
    if (end - start).days >= LONGEST_EVENT_DAYS:
        raise ValueError(f"An event can last at most {LONGEST_EVENT_DAYS} days.")
    if all_day and (start_time or end_time):
        raise ValueError("An all-day event has no times.")
    if not all_day:
        if start_time is None or end_time is None:
            raise ValueError("Give the times it starts and ends, or make it all day.")
        if end_time <= start_time:
            raise ValueError("The event must end after it starts.")


class EventOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    type: EventTypeOut
    title: str
    description: str | None
    level_id: uuid.UUID | None = Field(serialization_alias="levelId")
    level_name: str | None = Field(serialization_alias="levelName")
    academic_period_id: uuid.UUID | None = Field(serialization_alias="academicPeriodId")
    start_date: dt.date = Field(serialization_alias="startDate")
    end_date: dt.date = Field(serialization_alias="endDate")
    all_day: bool = Field(serialization_alias="allDay")
    start_time: dt.time | None = Field(serialization_alias="startTime")
    end_time: dt.time | None = Field(serialization_alias="endTime")
    location: str | None
    visibility: str
    status: str
    #: What it does, its type's say unless overridden.
    blocks_classes: bool = Field(serialization_alias="blocksClasses")
    blocks_exams: bool = Field(serialization_alias="blocksExams")
    blocks_classes_override: bool | None = Field(serialization_alias="blocksClassesOverride")
    blocks_exams_override: bool | None = Field(serialization_alias="blocksExamsOverride")
    published_at: dt.datetime | None = Field(serialization_alias="publishedAt")


# ── Public holidays ─────────────────────────────────────────────────────────


class HolidayOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    name: str
    year: int
    rule_id: uuid.UUID | None = Field(serialization_alias="ruleId")
    rule_code: str | None = Field(serialization_alias="ruleCode")
    #: The holiday's own date, and the day off (moved for a weekend, or by the President).
    actual_date: dt.date = Field(serialization_alias="actualDate")
    observed_date: dt.date = Field(serialization_alias="observedDate")
    status: str
    source: str
    admin_modified: bool = Field(serialization_alias="adminModified")
    #: The President may move it to a Monday or Friday.
    movable: bool
    confirmed_at: dt.datetime | None = Field(serialization_alias="confirmedAt")
    confirmed_by_name: str | None = Field(serialization_alias="confirmedByName")
    notes: str | None


class ToAnnounce(BaseModel):
    """A holiday whose date is announced each year, not yet entered for this one."""

    model_config = Out
    rule_id: uuid.UUID = Field(serialization_alias="ruleId")
    code: str
    name: str


class HolidayYearOut(BaseModel):
    model_config = Out
    year: int
    holidays: list[HolidayOut]
    to_announce: list[ToAnnounce] = Field(serialization_alias="toAnnounce")


class DeclareHoliday(BaseModel):
    """A holiday on the calendar by hand: an announced one (give its
    ``ruleId``), or a one-off the government declares (give its ``name``)."""

    model_config = Strict
    rule_id: uuid.UUID | None = Field(default=None, alias="ruleId")
    name: str | None = Field(default=None, min_length=2, max_length=80)
    date: dt.date
    #: Entered ahead of the announcement: it blocks lessons, and waits to be confirmed.
    provisional: bool = False
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("name", "notes")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _trimmed(value)

    @model_validator(mode="after")
    def _which(self) -> "DeclareHoliday":
        if (self.rule_id is None) == (self.name is None):
            raise ValueError("Give either the holiday it is (ruleId) or the name of a new one, not both.")
        return self


class HolidayChange(BaseModel):
    model_config = Strict
    observed_date: dt.date | None = Field(default=None, alias="observedDate")
    #: A one-off declared holiday only.
    name: str | None = Field(default=None, min_length=2, max_length=80)
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("name", "notes")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _trimmed(value)

    @model_validator(mode="after")
    def _something(self) -> "HolidayChange":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        if "observed_date" in self.model_fields_set and self.observed_date is None:
            raise ValueError("The holiday needs a date.")
        return self


class ConfirmHoliday(BaseModel):
    """Confirmed against the Ministry's list; give the date if it was moved."""

    model_config = Strict
    observed_date: dt.date | None = Field(default=None, alias="observedDate")
    notes: str | None = Field(default=None, max_length=500)

    @field_validator("notes")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return _trimmed(value)


class HolidayRuleOut(BaseModel):
    model_config = Out
    id: uuid.UUID
    code: str
    name: str
    rule_type: str = Field(serialization_alias="ruleType")
    month: int | None
    day: int | None
    weekday: int | None
    nth: int | None
    easter_offset_days: int | None = Field(serialization_alias="easterOffsetDays")
    weekend_substitution: str = Field(serialization_alias="weekendSubstitution")
    midweek_relocation_possible: bool = Field(serialization_alias="midweekRelocationPossible")
    effective_from_year: int = Field(serialization_alias="effectiveFromYear")
    effective_to_year: int | None = Field(serialization_alias="effectiveToYear")
    legal_reference: str | None = Field(serialization_alias="legalReference")
    is_active: bool = Field(serialization_alias="isActive")


# ── The days with no lessons ────────────────────────────────────────────────


class NonInstructionalDay(BaseModel):
    model_config = Out
    day: dt.date
    level_id: uuid.UUID | None = Field(serialization_alias="levelId")
    blocks_classes: bool = Field(serialization_alias="blocksClasses")
    blocks_exams: bool = Field(serialization_alias="blocksExams")
    reason: str
    source: Literal["HOLIDAY", "EVENT"]
