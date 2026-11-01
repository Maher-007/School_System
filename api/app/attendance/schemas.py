"""Attendance request and response shapes — 02-api-surface.md §11."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.schemas import CamelModel

Uuid = uuid.UUID


class CreateSession(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    course_offering_id: Uuid = Field(alias="courseOfferingId")
    session_date: dt.date = Field(alias="sessionDate")
    # 24-hour clock in the institution's timezone. Strings rather than
    # ``time`` so "8:00" and "08:00:00" are refused with one clear message.
    start_time: str = Field(alias="startTime", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    end_time: str = Field(alias="endTime", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")

    @model_validator(mode="after")
    def _ordered(self) -> "CreateSession":
        # Zero-padded 24-hour strings compare correctly as text.
        if self.end_time <= self.start_time:
            raise ValueError("The lesson must end after it starts.")
        return self


class AttendanceMarkIn(BaseModel):
    """One pupil's mark.

    ``minutesLate`` belongs to a LATE mark and nothing else. A CHECK
    constraint enforces the same rule; stating it here means a mistake comes
    back as a sentence rather than as a constraint violation.
    """

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    student_id: Uuid = Field(alias="studentId")
    status: Literal["PRESENT", "ABSENT", "LATE", "EXCUSED"]
    minutes_late: int | None = Field(default=None, alias="minutesLate", ge=1, le=600)
    excuse_note: str | None = Field(default=None, alias="excuseNote", max_length=500)

    @field_validator("excuse_note")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @model_validator(mode="after")
    def _late_only(self) -> "AttendanceMarkIn":
        if self.minutes_late is not None and self.status != "LATE":
            raise ValueError("Minutes late only apply to a pupil marked late.")
        return self


class SubmitRegister(BaseModel):
    model_config = ConfigDict(extra="forbid")

    marks: list[AttendanceMarkIn] = Field(min_length=1, max_length=200)

    @field_validator("marks")
    @classmethod
    def _no_duplicates(cls, value: list[AttendanceMarkIn]) -> list[AttendanceMarkIn]:
        if len({m.student_id for m in value}) != len(value):
            raise ValueError("The same pupil appears twice in this register.")
        return value


class ChangeSession(BaseModel):
    """``CANCELLED`` with a reason, or ``SCHEDULED`` to put it back."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    status: Literal["CANCELLED", "SCHEDULED"]
    cancellation_reason: str | None = Field(default=None, alias="cancellationReason", max_length=300)

    @field_validator("cancellation_reason")
    @classmethod
    def _trim(cls, value: str | None) -> str | None:
        return (value or "").strip() or None

    @model_validator(mode="after")
    def _why(self) -> "ChangeSession":
        if self.status == "CANCELLED" and self.cancellation_reason is None:
            raise ValueError("Say why the lesson did not happen.")
        return self


# ── Responses ───────────────────────────────────────────────────────────────


class ClassSessionOut(CamelModel):
    id: Uuid
    course_offering_id: Uuid = Field(serialization_alias="courseOfferingId")
    academic_period_id: Uuid = Field(serialization_alias="academicPeriodId")
    session_date: dt.date = Field(serialization_alias="sessionDate")
    start_time: dt.time = Field(serialization_alias="startTime")
    end_time: dt.time = Field(serialization_alias="endTime")
    status: str
    cancellation_reason: str | None = Field(serialization_alias="cancellationReason")
    attendance_submitted_at: dt.datetime | None = Field(
        serialization_alias="attendanceSubmittedAt"
    )
    #: The timetable it was made from; null for a lesson added by hand.
    timetable_id: Uuid | None = Field(default=None, serialization_alias="timetableId")
    room_id: Uuid | None = Field(default=None, serialization_alias="roomId")


class RegisterEntryOut(CamelModel):
    """One pupil on the register. The mark fields are null until it is taken."""

    student_id: Uuid = Field(alias="studentId")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    admission_number: str = Field(alias="admissionNumber")
    course_enrollment_id: Uuid = Field(alias="courseEnrollmentId")
    status: str | None
    minutes_late: int | None = Field(alias="minutesLate")
    excuse_note: str | None = Field(alias="excuseNote")
    version: int | None


class RegisterOut(BaseModel):
    session: ClassSessionOut
    entries: list[RegisterEntryOut]


class RegisterRecordedOut(BaseModel):
    recorded: int
