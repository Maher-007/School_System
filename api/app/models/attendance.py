"""Attendance — schema §10.

Two tables: the lesson (``class_sessions``) and one row per pupil per lesson
(``student_attendance_records``). Triggers in the database refuse a record for
a cancelled lesson and a record whose enrolment belongs to a different
offering, so neither rule is restated here.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import Date, DateTime, ForeignKey, Integer, SmallInteger, Text, Time
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import AttendanceMark, ClassSessionStatus


class ClassSession(Base):
    """One lesson: a subject, a date and a time."""

    __tablename__ = "class_sessions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    course_offering_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_offerings.id"))
    # Carried for per-period queries without a join. Taken from the offering,
    # never from the caller.
    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    # Made from this timetable's published version (stage T3), as its lesson
    # ``timetable_entry_id``; both null for a lesson a teacher added. The
    # entry id has no foreign key: it names the lesson in the PUBLISHED
    # version, and the working timetable's entries change under it.
    timetable_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    timetable_entry_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    room_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))

    session_date: Mapped[dt.date] = mapped_column(Date)
    start_time: Mapped[dt.time] = mapped_column(Time)
    end_time: Mapped[dt.time] = mapped_column(Time)

    taught_by_user_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    status: Mapped[ClassSessionStatus] = mapped_column(
        pg_enum(ClassSessionStatus, "class_session_status")
    )
    cancellation_reason: Mapped[str | None] = mapped_column(Text)

    # Null on a lesson that has started is the teacher's "registers still to
    # take" list — the most-used query on a teacher's dashboard.
    attendance_submitted_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    attendance_submitted_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))


class StudentAttendanceRecord(Base):
    """One pupil's mark for one lesson.

    It references the ENROLMENT rather than the student alone; a trigger
    checks that enrolment is in the lesson's subject, so a register cannot
    contain a pupil who never took it.
    """

    __tablename__ = "student_attendance_records"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    class_session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("class_sessions.id"))
    course_enrollment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("course_enrollments.id"))
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    session_date: Mapped[dt.date] = mapped_column(Date)
    academic_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))

    status: Mapped[AttendanceMark] = mapped_column(pg_enum(AttendanceMark, "attendance_mark"))
    minutes_late: Mapped[int | None] = mapped_column(SmallInteger)
    excuse_note: Mapped[str | None] = mapped_column(Text)

    recorded_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    # Optimistic concurrency: two teachers editing one register do not
    # silently overwrite each other.
    version: Mapped[int] = mapped_column(Integer, default=1)
