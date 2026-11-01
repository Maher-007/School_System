"""The academic calendar — 02-api-surface.md §9.

EVENTS go from DRAFT to PUBLISHED, and a published one is CANCELLED rather
than deleted, because people were told about it. Whether an event stops
lessons comes from its type unless the event says otherwise, and only an
all-day event can: a timed one never blocks a day.

HOLIDAYS are worked out from the rules (``holidays.py``) the first time a
year is asked for, and never again on their own: working a year out again is
asked for, and even then it leaves alone a date someone confirmed or changed.
Announced holidays (the Eids) are entered each year by hand. Taking a rule's
holiday off the calendar marks it CANCELLED, so working the year out again
does not bring it back.

The days with no lessons are the ``non_instructional_days`` view: holidays
(while still provisional too, A43) and the days of published blocking events.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.calendar import holidays, schemas
from app.common.problem import ProblemError
from app.models.academic import AcademicPeriod, Level
from app.models.calendar import CalendarEvent, CalendarEventType, PublicHolidayOccurrence, PublicHolidayRule
from app.models.enums import (
    BaseRole,
    CalendarEventStatus,
    CalendarVisibility,
    HolidayOccurrenceStatus,
    HolidayRuleType,
    HolidaySource,
)
from app.models.identity import User
from app.models.timetable import Timetable

#: Pupils and parents see what is meant for everyone; staff see all of it.
_FAMILY = (BaseRole.STUDENT, BaseRole.PARENT)
_FOR_EVERYONE = (CalendarVisibility.PUBLIC, CalendarVisibility.ALL_USERS)
#: How far a holiday's day off may move from its date: a weekend, or the
#: President moving a midweek one to the Monday or Friday.
_MOST_MOVED = dt.timedelta(days=7)
_KEEP = (HolidayOccurrenceStatus.CONFIRMED, HolidayOccurrenceStatus.CANCELLED)

FIRST_YEAR, LAST_YEAR = 1900, 9999


def _range(date_from: dt.date, date_to: dt.date) -> None:
    if date_to < date_from:
        raise ProblemError("UNPROCESSABLE", "The end of the range is before its start.")
    if (date_to - date_from).days > schemas.LONGEST_RANGE_DAYS:
        raise ProblemError("UNPROCESSABLE", f"Ask for at most {schemas.LONGEST_RANGE_DAYS} days at a time.")


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


async def _days_changed(session: AsyncSession) -> None:
    """Which days have lessons may have changed: every timetable's lessons
    are dated again when next needed (``timetable/lessons.py``)."""
    await session.execute(
        update(Timetable).where(Timetable.lessons_dated_version.is_not(None)).values(lessons_dated_version=None)
    )


# ── Public holidays ─────────────────────────────────────────────────────────


def _in_force(rule: PublicHolidayRule, year: int) -> bool:
    return (
        rule.is_active
        and rule.effective_from_year <= year
        and (rule.effective_to_year is None or year <= rule.effective_to_year)
    )


def _worked_out(rule: PublicHolidayRule) -> holidays.Rule:
    return holidays.Rule(
        id=rule.id, name=rule.name, rule_type=str(rule.rule_type), month=rule.month, day=rule.day,
        weekday=rule.weekday, nth=rule.nth, easter_offset_days=rule.easter_offset_days,
        weekend_substitution=str(rule.weekend_substitution),
        midweek_relocation_possible=rule.midweek_relocation_possible,
    )


async def _rules(session: AsyncSession, year: int) -> list[PublicHolidayRule]:
    rows = (await session.scalars(select(PublicHolidayRule).order_by(PublicHolidayRule.code))).all()
    return [r for r in rows if _in_force(r, year)]


async def _year_rows(session: AsyncSession, year: int) -> list[PublicHolidayOccurrence]:
    return list(
        (
            await session.scalars(
                select(PublicHolidayOccurrence)
                .where(PublicHolidayOccurrence.year == year)
                .order_by(PublicHolidayOccurrence.observed_date, PublicHolidayOccurrence.name)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


def _status(worked: holidays.Worked) -> HolidayOccurrenceStatus:
    return HolidayOccurrenceStatus.PROVISIONAL if worked.provisional else HolidayOccurrenceStatus.COMPUTED


async def ensure_year(session: AsyncSession, year: int) -> None:
    """Works out a year's holidays the first time it is needed.

    Only the missing ones are added, so a date someone changed stays as it
    is. Safe when two requests do it at once: the second adds nothing.
    """
    if not FIRST_YEAR <= year <= LAST_YEAR:
        return
    rules = [r for r in await _rules(session, year) if r.rule_type is not HolidayRuleType.ANNOUNCED]
    rows = await _year_rows(session, year)
    have = {r.rule_id for r in rows}
    if all(rule.id in have for rule in rules):
        return
    taken = [r.observed_date for r in rows if r.status is not HolidayOccurrenceStatus.CANCELLED]
    missing = [w for w in holidays.work_out(map(_worked_out, rules), year, taken) if w.rule_id not in have]
    await session.execute(
        insert(PublicHolidayOccurrence)
        .values(
            [
                {
                    "rule_id": w.rule_id, "year": year, "name": w.name, "actual_date": w.actual,
                    "observed_date": w.observed, "status": _status(w), "source": HolidaySource.RULE,
                    "admin_modified": False, "updated_at": _now(),
                }
                for w in missing
            ]
        )
        .on_conflict_do_nothing(index_elements=["rule_id", "year"], index_where=text("rule_id IS NOT NULL"))
    )


async def ensure_years(session: AsyncSession, first: dt.date, last: dt.date) -> None:
    for year in range(first.year, last.year + 1):
        await ensure_year(session, year)


async def _holiday_views(session: AsyncSession, rows: list[PublicHolidayOccurrence]) -> list[schemas.HolidayOut]:
    rules = {r.id: r for r in (await session.scalars(select(PublicHolidayRule))).all()}
    confirmers = {r.confirmed_by for r in rows if r.confirmed_by}
    names = {
        u.id: f"{u.first_name} {u.last_name}"
        for u in ((await session.scalars(select(User).where(User.id.in_(confirmers)))).all() if confirmers else [])
    }
    out = []
    for row in rows:
        rule = rules.get(row.rule_id) if row.rule_id else None
        out.append(
            schemas.HolidayOut(
                id=row.id, name=row.name, year=row.year, rule_id=row.rule_id, rule_code=rule.code if rule else None,
                actual_date=row.actual_date, observed_date=row.observed_date, status=str(row.status),
                source=str(row.source), admin_modified=row.admin_modified,
                movable=bool(rule and rule.midweek_relocation_possible), confirmed_at=row.confirmed_at,
                confirmed_by_name=names.get(row.confirmed_by), notes=row.notes,
            )
        )
    return out


async def holiday_year(session: AsyncSession, year: int) -> schemas.HolidayYearOut:
    await ensure_year(session, year)
    rows = await _year_rows(session, year)
    entered = {r.rule_id for r in rows}
    announced = [r for r in await _rules(session, year) if r.rule_type is HolidayRuleType.ANNOUNCED and r.id not in entered]
    return schemas.HolidayYearOut(
        year=year,
        holidays=await _holiday_views(session, rows),
        to_announce=[schemas.ToAnnounce(rule_id=r.id, code=r.code, name=r.name) for r in announced],
    )


async def recompute(session: AsyncSession, year: int) -> schemas.HolidayYearOut:
    """Works the year out again from the rules as they now stand.

    A date someone confirmed, changed or took off the calendar stays as it
    is, and so does a holiday declared by hand.
    """
    rows = await _year_rows(session, year)
    kept = [r for r in rows if r.rule_id is None or r.admin_modified or r.status in _KEEP]
    taken = [r.observed_date for r in kept if r.status is not HolidayOccurrenceStatus.CANCELLED]
    rules = [r for r in await _rules(session, year) if r.rule_type is not HolidayRuleType.ANNOUNCED]
    worked = {w.rule_id: w for w in holidays.work_out(map(_worked_out, rules), year, taken)}
    for row in kept:
        worked.pop(row.rule_id, None)
    for row in rows:
        if row in kept:
            continue
        found = worked.pop(row.rule_id, None)
        if found is None:
            # Its rule is no longer law that year.
            await session.delete(row)
            continue
        row.name, row.actual_date, row.observed_date, row.status = found.name, found.actual, found.observed, _status(found)
    for w in worked.values():
        session.add(
            PublicHolidayOccurrence(
                rule_id=w.rule_id, year=year, name=w.name, actual_date=w.actual, observed_date=w.observed,
                status=_status(w), source=HolidaySource.RULE, admin_modified=False,
            )
        )
    await session.flush()
    await _days_changed(session)
    return await holiday_year(session, year)


async def _holiday(session: AsyncSession, holiday_id: uuid.UUID) -> PublicHolidayOccurrence:
    row = await session.get(PublicHolidayOccurrence, holiday_id, with_for_update=True)
    if row is None:
        raise ProblemError.not_found("That holiday")
    return row


async def _one(session: AsyncSession, row: PublicHolidayOccurrence) -> schemas.HolidayOut:
    """A holiday as it now is, after a change to it."""
    await session.flush()
    await _days_changed(session)
    await session.refresh(row)
    return (await _holiday_views(session, [row]))[0]


def _move(row: PublicHolidayOccurrence, day: dt.date) -> None:
    """A rule's holiday keeps its own date and moves its day off; a declared
    one simply moves."""
    if row.rule_id is None:
        row.actual_date = row.observed_date = day
        row.year = day.year
        return
    if abs(day - row.actual_date) > _MOST_MOVED:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{row.name} is on {row.actual_date.day} {row.actual_date:%B}; its day off can move by a week at most.",
        )
    row.observed_date = day


async def declare(session: AsyncSession, body: schemas.DeclareHoliday, by: uuid.UUID) -> schemas.HolidayOut:
    row = PublicHolidayOccurrence(
        year=body.date.year, actual_date=body.date, observed_date=body.date, admin_modified=True, notes=body.notes,
        status=HolidayOccurrenceStatus.PROVISIONAL if body.provisional else HolidayOccurrenceStatus.CONFIRMED,
    )
    if not body.provisional:
        row.confirmed_by, row.confirmed_at = by, _now()
    if body.rule_id is not None:
        rule = await session.get(PublicHolidayRule, body.rule_id)
        if rule is None:
            raise ProblemError.not_found("That holiday")
        if rule.rule_type is not HolidayRuleType.ANNOUNCED:
            raise ProblemError(
                "UNPROCESSABLE", f"{rule.name} is worked out from its rule each year. Change that year's date instead."
            )
        if not _in_force(rule, body.date.year):
            raise ProblemError("UNPROCESSABLE", f"{rule.name} is not a public holiday in {body.date.year}.")
        row.rule_id, row.name, row.source = rule.id, rule.name, HolidaySource.RULE
    else:
        row.name, row.source = body.name, HolidaySource.ADMIN_DECLARED
    session.add(row)
    try:
        return await _one(session, row)
    except IntegrityError as error:
        await session.rollback()
        if "public_holiday_occurrences_rule_year" in str(error.orig):
            raise ProblemError(
                "STATE_INVALID", f"{row.name} {body.date.year} is already on the calendar. Change its date instead."
            ) from error
        raise


async def change_holiday(
    session: AsyncSession, holiday_id: uuid.UUID, body: schemas.HolidayChange, by: uuid.UUID
) -> schemas.HolidayOut:
    row = await _holiday(session, holiday_id)
    if row.status is HolidayOccurrenceStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "That holiday was taken off the calendar.")
    if body.observed_date is not None:
        _move(row, body.observed_date)
    if "name" in body.model_fields_set and body.name is not None:
        if row.rule_id is not None:
            raise ProblemError("UNPROCESSABLE", f"{row.name} keeps its name. Only a holiday declared by hand can be renamed.")
        row.name = body.name
    if "notes" in body.model_fields_set:
        row.notes = body.notes
    row.admin_modified = True
    return await _one(session, row)


async def confirm(
    session: AsyncSession, holiday_id: uuid.UUID, body: schemas.ConfirmHoliday, by: uuid.UUID
) -> schemas.HolidayOut:
    row = await _holiday(session, holiday_id)
    if row.status is HolidayOccurrenceStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "That holiday was taken off the calendar.")
    moved = body.observed_date is not None and body.observed_date != row.observed_date
    if row.status is HolidayOccurrenceStatus.CONFIRMED and not moved and body.notes is None:
        return await _one(session, row)
    if moved:
        _move(row, body.observed_date)
    if body.notes is not None:
        row.notes = body.notes
    row.status, row.confirmed_by, row.confirmed_at, row.admin_modified = HolidayOccurrenceStatus.CONFIRMED, by, _now(), True
    return await _one(session, row)


async def remove_holiday(session: AsyncSession, holiday_id: uuid.UUID) -> None:
    """A holiday declared by hand is deleted; a rule's is marked CANCELLED,
    so that working the year out again does not put it back."""
    row = await _holiday(session, holiday_id)
    if row.rule_id is None:
        await session.delete(row)
    else:
        row.status, row.admin_modified = HolidayOccurrenceStatus.CANCELLED, True
    await session.flush()
    await _days_changed(session)


async def holiday_rules(session: AsyncSession) -> list[schemas.HolidayRuleOut]:
    rows = (await session.scalars(select(PublicHolidayRule).order_by(PublicHolidayRule.code))).all()
    return [
        schemas.HolidayRuleOut(
            id=r.id, code=r.code, name=r.name, rule_type=str(r.rule_type), month=r.month, day=r.day,
            weekday=r.weekday, nth=r.nth, easter_offset_days=r.easter_offset_days,
            weekend_substitution=str(r.weekend_substitution), midweek_relocation_possible=r.midweek_relocation_possible,
            effective_from_year=r.effective_from_year, effective_to_year=r.effective_to_year,
            legal_reference=r.legal_reference, is_active=r.is_active,
        )
        for r in rows
    ]


# ── Events ──────────────────────────────────────────────────────────────────


def _type_view(t: CalendarEventType) -> schemas.EventTypeOut:
    return schemas.EventTypeOut(
        id=t.id, code=t.code, name=t.name, colour_token=t.colour_token, icon=t.icon, blocks_classes=t.blocks_classes,
        blocks_exams=t.blocks_exams, default_visibility=str(t.default_visibility),
    )


async def event_types(session: AsyncSession) -> list[schemas.EventTypeOut]:
    rows = (await session.scalars(select(CalendarEventType).order_by(CalendarEventType.sort_order, CalendarEventType.name))).all()
    return [_type_view(t) for t in rows]


def _blocks(event: CalendarEvent, kind: CalendarEventType) -> tuple[bool, bool]:
    classes = kind.blocks_classes if event.blocks_classes_override is None else event.blocks_classes_override
    exams = kind.blocks_exams if event.blocks_exams_override is None else event.blocks_exams_override
    return classes, exams


async def _event_views(session: AsyncSession, events: list[CalendarEvent]) -> list[schemas.EventOut]:
    kinds = {t.id: t for t in (await session.scalars(select(CalendarEventType))).all()}
    level_ids = {e.level_id for e in events if e.level_id}
    levels = {
        lv.id: lv.name
        for lv in ((await session.scalars(select(Level).where(Level.id.in_(level_ids)))).all() if level_ids else [])
    }
    out = []
    for e in events:
        kind = kinds[e.event_type_id]
        classes, exams = _blocks(e, kind)
        out.append(
            schemas.EventOut(
                id=e.id, type=_type_view(kind), title=e.title, description=e.description, level_id=e.level_id,
                level_name=levels.get(e.level_id), academic_period_id=e.academic_period_id, start_date=e.start_date,
                end_date=e.end_date, all_day=e.all_day, start_time=e.start_time, end_time=e.end_time,
                location=e.location, visibility=str(e.visibility), status=str(e.status), blocks_classes=classes,
                blocks_exams=exams, blocks_classes_override=e.blocks_classes_override,
                blocks_exams_override=e.blocks_exams_override, published_at=e.published_at,
            )
        )
    return out


async def list_events(
    session: AsyncSession,
    scope: AccessScope,
    date_from: dt.date,
    date_to: dt.date,
    *,
    level_id: uuid.UUID | None = None,
    unpublished: bool = False,
) -> list[schemas.EventOut]:
    """Events overlapping the range. Drafts only for those who manage the
    calendar; a cancelled one stays listed if people had been told of it."""
    _range(date_from, date_to)
    stmt = select(CalendarEvent).where(CalendarEvent.start_date <= date_to, CalendarEvent.end_date >= date_from)
    if level_id is not None:
        stmt = stmt.where(CalendarEvent.level_id.is_(None) | (CalendarEvent.level_id == level_id))
    if scope.base_role in _FAMILY:
        stmt = stmt.where(CalendarEvent.visibility.in_(_FOR_EVERYONE))
    if not unpublished:
        stmt = stmt.where(CalendarEvent.published_at.is_not(None))
    rows = (
        await session.scalars(
            stmt.order_by(CalendarEvent.start_date, CalendarEvent.start_time.nulls_first(), CalendarEvent.title)
        )
    ).all()
    return await _event_views(session, list(rows))


async def _event(session: AsyncSession, event_id: uuid.UUID) -> CalendarEvent:
    event = await session.get(CalendarEvent, event_id, with_for_update=True)
    if event is None:
        raise ProblemError.not_found("That event")
    return event


async def _check_event(session: AsyncSession, event: CalendarEvent) -> None:
    """What the request shapes cannot see: the type, the term's level, and
    whether a timed event is being asked to stop lessons."""
    kind = await session.get(CalendarEventType, event.event_type_id)
    if kind is None:
        raise ProblemError.not_found("That kind of event")
    if event.academic_period_id is not None:
        period = await session.get(AcademicPeriod, event.academic_period_id)
        if period is None:
            raise ProblemError.not_found("That term")
        if event.level_id is not None and event.level_id != period.level_id:
            raise ProblemError("UNPROCESSABLE", "That term belongs to another level.")
        event.level_id, event.academic_year_id = period.level_id, period.academic_year_id
    else:
        event.academic_year_id = None
    if event.level_id is not None and await session.get(Level, event.level_id) is None:
        raise ProblemError.not_found("That level")
    try:
        schemas._check_dates(event.start_date, event.end_date, event.all_day, event.start_time, event.end_time)
    except ValueError as error:
        raise ProblemError("UNPROCESSABLE", str(error)) from error
    if not event.all_day and any(_blocks(event, kind)):
        raise ProblemError(
            "UNPROCESSABLE",
            "An event that stops lessons or exams lasts whole days. Make it all day, or say it does not stop them.",
        )


async def create_event(session: AsyncSession, body: schemas.EventIn, by: uuid.UUID) -> schemas.EventOut:
    kind = await session.get(CalendarEventType, body.event_type_id)
    if kind is None:
        raise ProblemError.not_found("That kind of event")
    event = CalendarEvent(
        event_type_id=kind.id, title=body.title, description=body.description, level_id=body.level_id,
        academic_period_id=body.academic_period_id, start_date=body.start_date, end_date=body.end_date,
        all_day=body.all_day, start_time=body.start_time, end_time=body.end_time, location=body.location,
        visibility=CalendarVisibility(body.visibility) if body.visibility else kind.default_visibility,
        status=CalendarEventStatus.DRAFT, blocks_classes_override=body.blocks_classes,
        blocks_exams_override=body.blocks_exams, reminder_days_before=[], created_by=by,
    )
    await _check_event(session, event)
    session.add(event)
    await session.flush()
    await session.refresh(event)
    return (await _event_views(session, [event]))[0]


_CHANGEABLE = {
    "event_type_id": "event_type_id", "title": "title", "description": "description", "level_id": "level_id",
    "academic_period_id": "academic_period_id", "start_date": "start_date", "end_date": "end_date",
    "all_day": "all_day", "start_time": "start_time", "end_time": "end_time", "location": "location",
    "visibility": "visibility", "blocks_classes": "blocks_classes_override", "blocks_exams": "blocks_exams_override",
}


async def change_event(
    session: AsyncSession, event_id: uuid.UUID, body: schemas.EventChange, by: uuid.UUID
) -> schemas.EventOut:
    event = await _event(session, event_id)
    if event.status is CalendarEventStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "A cancelled event cannot be changed.")
    for field in body.model_fields_set:
        value = getattr(body, field)
        if field == "visibility":
            value = CalendarVisibility(value)
        setattr(event, _CHANGEABLE[field], value)
    if body.all_day:
        # Made all day: its times go, rather than being refused.
        event.start_time = event.end_time = None
    await _check_event(session, event)
    event.updated_by = by
    await session.flush()
    if event.status is CalendarEventStatus.PUBLISHED:
        await _days_changed(session)
    await session.refresh(event)
    return (await _event_views(session, [event]))[0]


async def publish_event(session: AsyncSession, event_id: uuid.UUID, by: uuid.UUID) -> schemas.EventOut:
    event = await _event(session, event_id)
    if event.status is CalendarEventStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "A cancelled event cannot be published.")
    if event.status is CalendarEventStatus.DRAFT:
        event.status, event.published_at, event.updated_by = CalendarEventStatus.PUBLISHED, _now(), by
        await session.flush()
        await _days_changed(session)
        await session.refresh(event)
    return (await _event_views(session, [event]))[0]


async def cancel_event(session: AsyncSession, event_id: uuid.UUID, by: uuid.UUID) -> schemas.EventOut:
    event = await _event(session, event_id)
    if event.status is CalendarEventStatus.DRAFT:
        raise ProblemError("STATE_INVALID", "Nobody has been told of a draft: delete it instead.")
    if event.status is CalendarEventStatus.PUBLISHED:
        event.status, event.updated_by = CalendarEventStatus.CANCELLED, by
        await session.flush()
        await _days_changed(session)
        await session.refresh(event)
    return (await _event_views(session, [event]))[0]


async def delete_event(session: AsyncSession, event_id: uuid.UUID) -> None:
    event = await _event(session, event_id)
    if event.status is not CalendarEventStatus.DRAFT:
        raise ProblemError("STATE_INVALID", "Only a draft can be deleted. Cancel a published event instead.")
    await session.delete(event)
    await session.flush()


# ── The days with no lessons ────────────────────────────────────────────────


async def non_instructional_days(
    session: AsyncSession, date_from: dt.date, date_to: dt.date, level_id: uuid.UUID | None = None
) -> list[schemas.NonInstructionalDay]:
    """Each day in the range that stops lessons or exams, and why. With a
    level, what applies to it: the whole school's days and its own."""
    _range(date_from, date_to)
    await ensure_years(session, date_from, date_to)
    rows = (
        await session.execute(
            text(
                "SELECT day, level_id, blocks_classes, blocks_exams, reason, source FROM non_instructional_days "
                "WHERE day BETWEEN :f AND :t AND (CAST(:level AS uuid) IS NULL OR level_id IS NULL OR level_id = :level) "
                "ORDER BY day, source DESC, reason"
            ),
            {"f": date_from, "t": date_to, "level": level_id},
        )
    ).all()
    return [
        schemas.NonInstructionalDay(
            day=r.day, level_id=r.level_id, blocks_classes=r.blocks_classes, blocks_exams=r.blocks_exams,
            reason=r.reason, source=r.source,
        )
        for r in rows
    ]


async def days_without_lessons(
    session: AsyncSession, level_id: uuid.UUID, first: dt.date, last: dt.date
) -> dict[dt.date, str]:
    """The days a level has no lessons, each with a reason to show."""
    days: dict[dt.date, str] = {}
    for row in await non_instructional_days(session, first, last, level_id):
        if row.blocks_classes:
            days.setdefault(row.day, row.reason)
    return days
