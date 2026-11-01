"""Dated lessons — stage T3: from the published week to a register a day.

The published timetable is a week; a register is for a day. This makes the
lessons (``class_sessions``) from the published version of each timetable,
for every school day from today to two weeks ahead, and never on a day with
no lessons: a public holiday (even one still to be confirmed), or a published
mid-term break or closure for the level.

THERE IS NO JOB RUNNER YET, so it happens when the lessons are needed: when
a teacher's registers are listed, and when a timetable is published. A
timetable remembers how far it is dated and from which version, so most
requests cost one query. A change to the calendar clears the version on
every timetable (``calendar.service``), so the next request dates them again.

WHAT IS HISTORY IS NEVER CHANGED. A lesson whose register was taken, or that
was cancelled, or that has started, stays as it is whatever the timetable
does next. Anything still ahead follows the published timetable as it now
stands: it moves with its lesson, takes its new room, and goes if its lesson
has gone. A day that has become a day with no lessons loses the lessons not
taken on it, past or not: a closure is often recorded the day after.

Days nobody asked about are filled in when somebody next does (from the day
after the last dated, never from before the timetable was first dated), so a
teacher away for a week still finds that week's registers to take.
"""

from __future__ import annotations

import datetime as dt
import uuid
from zoneinfo import ZoneInfo

from sqlalchemy import and_, delete, exists, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.calendar import service as calendar
from app.config import get_settings
from app.models.academic import AcademicPeriod
from app.models.attendance import ClassSession, StudentAttendanceRecord
from app.models.enums import ClassSessionStatus
from app.models.timetable import Timetable, TimetableVersion

#: How far ahead lessons are made: today and the thirteen days after it.
AHEAD = dt.timedelta(days=13)
ONE_DAY = dt.timedelta(days=1)


def _clock() -> dt.datetime:
    """Now, where the school is."""
    return dt.datetime.now(ZoneInfo(get_settings().institution_timezone))


def _today() -> dt.date:
    return _clock().date()


def _window(timetable: Timetable, period: AcademicPeriod, today: dt.date) -> tuple[dt.date, dt.date] | None:
    """The days to date: from the first not yet dated (today, the first
    time) to two weeks ahead, inside the term."""
    dated = timetable.lessons_dated_through
    first = max(period.start_date, today if dated is None else min(today, dated + ONE_DAY))
    last = min(period.end_date, today + AHEAD)
    return (first, last) if first <= last else None


def _due(timetable: Timetable, period: AcademicPeriod, today: dt.date) -> bool:
    if timetable.current_version == 0:
        return False
    window = _window(timetable, period, today)
    if window is None:
        return False
    dated = timetable.lessons_dated_through
    return dated is None or dated < window[1] or timetable.lessons_dated_version != timetable.current_version


def in_effect(entry: dict, day: dt.date) -> bool:
    """Whether a published lesson runs on that day (a snapshot from before
    stage T3 has no dates: the whole term)."""
    starts, ends = entry.get("validFrom"), entry.get("validTo")
    return (starts is None or dt.date.fromisoformat(starts) <= day) and (ends is None or day <= dt.date.fromisoformat(ends))


def _untaken():
    """A lesson nothing has happened to yet: scheduled, its register not taken."""
    return and_(
        ClassSession.status == ClassSessionStatus.SCHEDULED,
        ClassSession.attendance_submitted_at.is_(None),
        ~exists().where(StudentAttendanceRecord.class_session_id == ClassSession.id),
    )


async def ensure(session: AsyncSession) -> None:
    """Dates every timetable that needs it. Cheap when none does."""
    today = _today()
    rows = (
        await session.execute(
            select(Timetable, AcademicPeriod)
            .join(AcademicPeriod, AcademicPeriod.id == Timetable.academic_period_id)
            .where(
                Timetable.current_version > 0,
                AcademicPeriod.end_date >= today - AHEAD,
                AcademicPeriod.start_date <= today + AHEAD,
            )
        )
    ).all()
    for timetable, period in rows:
        if _due(timetable, period, today):
            await date_lessons(session, timetable.id)


async def date_lessons(session: AsyncSession, timetable_id: uuid.UUID) -> None:
    """Brings one timetable's lessons in line with its published version and
    the calendar, for the days it is due. Two requests at once wait for each
    other on the timetable's row; the second then finds nothing to do."""
    now = _clock()
    today, at = now.date(), now.time().replace(tzinfo=None)
    timetable = await session.get(Timetable, timetable_id, with_for_update=True, populate_existing=True)
    if timetable is None:
        return
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    if not _due(timetable, period, today):
        return
    first, last = _window(timetable, period, today)
    version = await session.scalar(
        select(TimetableVersion).where(
            TimetableVersion.timetable_id == timetable.id, TimetableVersion.version == timetable.current_version
        )
    )
    entries = version.snapshot.get("entries", []) if version else []
    closed = await calendar.days_without_lessons(session, period.level_id, period.start_date, last)
    # Today was dated before now: its lessons that have started are history,
    # and one added after its time is not made.
    today_dated = timetable.lessons_dated_through is not None and timetable.lessons_dated_through >= today

    # A day that has become a day with no lessons loses those not taken.
    if closed:
        await session.execute(
            delete(ClassSession)
            .where(ClassSession.timetable_id == timetable.id, ClassSession.session_date.in_(list(closed)), _untaken())
            .execution_options(synchronize_session=False)
        )

    wanted: dict[tuple[uuid.UUID, dt.date], dict] = {}
    day = first
    while day <= last:
        if day not in closed:
            for entry in entries:
                if entry["dayOfWeek"] == day.isoweekday() and in_effect(entry, day):
                    wanted[(uuid.UUID(entry["id"]), day)] = entry
        day += ONE_DAY

    existing = (
        await session.execute(
            select(ClassSession, _untaken().label("untaken")).where(
                ClassSession.timetable_id == timetable.id, ClassSession.session_date.between(first, last)
            )
        )
    ).all()
    for lesson, untaken in existing:
        started = lesson.session_date < today or (lesson.session_date == today and lesson.start_time <= at)
        entry = wanted.pop((lesson.timetable_entry_id, lesson.session_date), None)
        if not untaken or started:
            continue
        if entry is None:
            await session.delete(lesson)
            continue
        lesson.start_time = dt.time.fromisoformat(entry["startTime"])
        lesson.end_time = dt.time.fromisoformat(entry["endTime"])
        lesson.room_id = _room(entry)
        lesson.course_offering_id = uuid.UUID(entry["offeringId"])

    rows = [
        {
            "course_offering_id": uuid.UUID(entry["offeringId"]),
            "academic_period_id": period.id,
            "timetable_id": timetable.id,
            "timetable_entry_id": entry_id,
            "room_id": _room(entry),
            "session_date": day,
            "start_time": dt.time.fromisoformat(entry["startTime"]),
            "end_time": dt.time.fromisoformat(entry["endTime"]),
            "status": ClassSessionStatus.SCHEDULED,
            "updated_at": dt.datetime.now(dt.UTC),
        }
        for (entry_id, day), entry in wanted.items()
        if not (today_dated and day == today and dt.time.fromisoformat(entry["startTime"]) <= at)
    ]
    if rows:
        await session.execute(
            insert(ClassSession)
            .values(rows)
            .on_conflict_do_nothing(
                index_elements=["timetable_entry_id", "session_date"], index_where=ClassSession.timetable_entry_id.is_not(None)
            )
        )
    timetable.lessons_dated_through = max(last, timetable.lessons_dated_through or last)
    timetable.lessons_dated_version = timetable.current_version
    await session.flush()


def _room(entry: dict) -> uuid.UUID | None:
    room = entry.get("room")
    return uuid.UUID(room["id"]) if room else None

