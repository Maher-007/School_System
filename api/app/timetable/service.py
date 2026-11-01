"""The class timetable — schema §11, API §12 and §4.4, stage T1.

A lesson is placed by its first bell slot and covers as many teaching slots
as the subject's session length. Before anything is written, ``check`` looks
for what would clash, the way the database will: the same teacher, room or
class booked at an overlapping time on overlapping dates, anywhere (A17),
unless the two are parallel electives of one option block (A18). It also
finds what the database cannot know: a teacher marked unavailable, a room
too small. A clash refuses the write with the list (409); a soft problem (a
teacher's "prefer not", a subject twice in a day) comes back as a warning.

The exclusion constraint on the bookings is the backstop: if two people
place lessons at the same moment, one of them gets the same 409.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass, field

from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import (
    AcademicPeriod,
    ClassGroup,
    Course,
    CourseEnrollment,
    CourseOffering,
    CourseOfferingTeacher,
    Level,
)
from app.models.enums import (
    AccessCondition,
    AvailabilityKind,
    BellSlotType,
    CourseEnrollmentStatus,
    EntrySource,
    PeriodType,
    RoomType,
    TimetableStatus,
)
from app.models.identity import User
from app.models.timetable import (
    BellSchedule,
    BellScheduleSlot,
    CourseOfferingAudience,
    Room,
    TeacherUnavailability,
    Timetable,
    TimetableEntry,
    TimetableVersion,
)
from app.timetable import lessons as dated, schemas

DAYS = {1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday", 7: "Sunday"}


def _require_any(scope: AccessScope, action: str) -> None:
    scope.require(AccessCondition.ANY_IN_SCOPE, action)


def _minutes(t: dt.time) -> int:
    return t.hour * 60 + t.minute


def _week(day: int, start: dt.time, end: dt.time) -> tuple[int, int]:
    return (day - 1) * 1440 + _minutes(start), (day - 1) * 1440 + _minutes(end)


def _hhmm(t: dt.time) -> str:
    return t.strftime("%H:%M")


def _exclusion(error: IntegrityError) -> bool:
    return "timetable_no_double_booking" in str(error.orig)


# ── Rooms ───────────────────────────────────────────────────────────────────


def _room_view(r: Room) -> schemas.RoomOut:
    return schemas.RoomOut(
        id=r.id, code=r.code, name=r.name, building=r.building, room_type=str(r.room_type), capacity=r.capacity,
        exam_capacity=r.exam_capacity, is_shared_space=r.is_shared_space, restricted_level_id=r.restricted_level_id,
        is_active=r.is_active,
    )


async def list_rooms(session: AsyncSession, scope: AccessScope, *, include_inactive: bool) -> list[schemas.RoomOut]:
    _require_any(scope, "see rooms")
    stmt = select(Room)
    if not include_inactive:
        stmt = stmt.where(Room.is_active.is_(True))
    return [_room_view(r) for r in (await session.scalars(stmt.order_by(Room.code))).all()]


async def create_room(session: AsyncSession, scope: AccessScope, body: schemas.CreateRoom) -> schemas.RoomOut:
    _require_any(scope, "add rooms")
    room = Room(
        code=body.code, name=body.name.strip(), building=(body.building or "").strip() or None, room_type=RoomType(body.room_type),
        capacity=body.capacity, exam_capacity=body.exam_capacity, is_shared_space=body.is_shared_space,
        restricted_level_id=body.restricted_level_id, features=[], is_active=True,
    )
    session.add(room)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise ProblemError("STATE_INVALID", f"There is already a room {body.code}.") from error
    return _room_view(room)


async def update_room(session: AsyncSession, scope: AccessScope, room_id: uuid.UUID, body: schemas.UpdateRoom) -> schemas.RoomOut:
    _require_any(scope, "change rooms")
    room = await session.get(Room, room_id)
    if room is None:
        raise ProblemError.not_found("That room")
    for name in body.model_fields_set:
        value = getattr(body, name)
        if name == "room_type" and value is not None:
            value = RoomType(value)
        setattr(room, name, value.strip() if isinstance(value, str) else value)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if _exclusion(error):
            raise ProblemError(
                "SCHEDULING_CONFLICT", "Two lessons use this room at the same time, so it must stay a shared space."
            ) from error
        raise
    return _room_view(room)


# ── Bell schedules ──────────────────────────────────────────────────────────


async def _schedule_view(session: AsyncSession, schedule: BellSchedule) -> schemas.BellScheduleOut:
    slots = (
        await session.scalars(
            select(BellScheduleSlot).where(BellScheduleSlot.bell_schedule_id == schedule.id)
            .order_by(BellScheduleSlot.day_of_week, BellScheduleSlot.start_time)
        )
    ).all()
    used = await session.scalar(select(func.count()).where(Timetable.bell_schedule_id == schedule.id))
    return schemas.BellScheduleOut(
        id=schedule.id,
        level_id=schedule.level_id,
        name=schedule.name,
        is_default=schedule.is_default,
        in_use=bool(used),
        slots=[
            schemas.SlotOut(
                id=s.id, day_of_week=s.day_of_week, slot_index=s.slot_index, start_time=s.start_time,
                end_time=s.end_time, slot_type=str(s.slot_type), label=s.label,
            )
            for s in slots
        ],
    )


async def _write_slots(session: AsyncSession, schedule: BellSchedule, slots: list[schemas.SlotIn]) -> None:
    by_day: dict[int, list[schemas.SlotIn]] = {}
    for slot in slots:
        by_day.setdefault(slot.day_of_week, []).append(slot)
    for day, day_slots in by_day.items():
        for index, slot in enumerate(sorted(day_slots, key=lambda x: x.start_time)):
            session.add(
                BellScheduleSlot(
                    bell_schedule_id=schedule.id, day_of_week=day, slot_index=index, start_time=slot.start_time,
                    end_time=slot.end_time, slot_type=BellSlotType(slot.slot_type), label=(slot.label or "").strip() or None,
                )
            )
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if "bell_schedule_slots_no_overlap" in str(error.orig):
            raise ProblemError("UNPROCESSABLE", "Two slots on the same day overlap. Each must end before the next begins.") from error
        raise


async def _only_default(session: AsyncSession, schedule: BellSchedule) -> None:
    others = (
        await session.scalars(
            select(BellSchedule).where(
                BellSchedule.level_id == schedule.level_id, BellSchedule.is_default.is_(True), BellSchedule.id != schedule.id
            )
        )
    ).all()
    for other in others:
        other.is_default = False
    await session.flush()


async def list_bell_schedules(
    session: AsyncSession, scope: AccessScope, *, level_id: uuid.UUID | None
) -> list[schemas.BellScheduleOut]:
    _require_any(scope, "see bell schedules")
    stmt = select(BellSchedule)
    if level_id:
        stmt = stmt.where(BellSchedule.level_id == level_id)
    rows = (await session.scalars(stmt.order_by(BellSchedule.is_default.desc(), BellSchedule.name))).all()
    return [await _schedule_view(session, s) for s in rows]


async def create_bell_schedule(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateBellSchedule
) -> schemas.BellScheduleOut:
    _require_any(scope, "add bell schedules")
    if await session.get(Level, body.level_id) is None:
        raise ProblemError.not_found("That level")
    first = not await session.scalar(select(func.count()).where(BellSchedule.level_id == body.level_id))
    schedule = BellSchedule(level_id=body.level_id, name=body.name.strip(), is_default=body.is_default or first)
    if schedule.is_default:
        await _only_default(session, schedule)
    session.add(schedule)
    await session.flush()
    await _write_slots(session, schedule, body.slots)
    return await _schedule_view(session, schedule)


async def update_bell_schedule(
    session: AsyncSession, scope: AccessScope, schedule_id: uuid.UUID, body: schemas.UpdateBellSchedule
) -> schemas.BellScheduleOut:
    _require_any(scope, "change bell schedules")
    schedule = await session.get(BellSchedule, schedule_id)
    if schedule is None:
        raise ProblemError.not_found("That bell schedule")
    if body.name is not None:
        schedule.name = body.name.strip()
    if body.is_default:
        await _only_default(session, schedule)
        schedule.is_default = True
    elif body.is_default is False:
        schedule.is_default = False
    if body.slots is not None:
        if await session.scalar(select(func.count()).where(Timetable.bell_schedule_id == schedule.id)):
            raise ProblemError(
                "STATE_INVALID", "A timetable is built on this schedule, so its slots cannot change. Make a new schedule instead."
            )
        await session.execute(delete(BellScheduleSlot).where(BellScheduleSlot.bell_schedule_id == schedule.id))
        await _write_slots(session, schedule, body.slots)
    await session.flush()
    return await _schedule_view(session, schedule)


# ── An offering, for the timetable ──────────────────────────────────────────


async def _audience(session: AsyncSession, offering_id: uuid.UUID) -> list[uuid.UUID]:
    return list(
        (await session.scalars(select(CourseOfferingAudience.class_group_id).where(CourseOfferingAudience.course_offering_id == offering_id))).all()
    )


async def set_offering_timetabling(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID, body: schemas.OfferingTimetabling
) -> schemas.OfferingTimetablingOut:
    _require_any(scope, "set up a subject for the timetable")
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")
    fields = body.model_fields_set
    if "periods_per_week" in fields and body.periods_per_week is not None:
        offering.periods_per_week = body.periods_per_week
    if "session_length" in fields and body.session_length is not None:
        offering.session_length = body.session_length
    if "required_room_type" in fields:
        offering.required_room_type = RoomType(body.required_room_type) if body.required_room_type else None
    if "preferred_room_id" in fields:
        if body.preferred_room_id and await session.get(Room, body.preferred_room_id) is None:
            raise ProblemError.not_found("That room")
        offering.preferred_room_id = body.preferred_room_id
    if "option_block_code" in fields:
        offering.option_block_code = body.option_block_code
    try:
        await session.flush()
        if body.class_group_ids is not None:
            period = await session.get(AcademicPeriod, offering.academic_period_id)
            assert period is not None
            wanted = set(body.class_group_ids)
            if period.period_type == PeriodType.TERM and len(wanted) > 1:
                raise ProblemError("UNPROCESSABLE", "A JHS or SHS subject is for one class. Make a section for each class.")
            if wanted:
                found = (
                    await session.scalars(
                        select(ClassGroup.id).where(
                            ClassGroup.id.in_(wanted),
                            ClassGroup.level_id == offering.level_id,
                            ClassGroup.academic_year_id == period.academic_year_id,
                        )
                    )
                ).all()
                if len(found) != len(wanted):
                    raise ProblemError("UNPROCESSABLE", "Every class must be of this subject's level and school year.")
            current = set(await _audience(session, offering.id))
            if wanted - current or current - wanted:
                await session.execute(
                    delete(CourseOfferingAudience).where(
                        CourseOfferingAudience.course_offering_id == offering.id,
                        CourseOfferingAudience.class_group_id.in_(current - wanted),
                    )
                )
                for class_id in wanted - current:
                    session.add(CourseOfferingAudience(course_offering_id=offering.id, class_group_id=class_id))
                await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if _exclusion(error):
            raise ProblemError(
                "SCHEDULING_CONFLICT",
                "That class already has a lesson at a time this subject is timetabled. Move one of the lessons first.",
            ) from error
        raise
    return schemas.OfferingTimetablingOut(
        offering_id=offering.id,
        periods_per_week=offering.periods_per_week,
        session_length=offering.session_length,
        required_room_type=str(offering.required_room_type) if offering.required_room_type else None,
        preferred_room_id=offering.preferred_room_id,
        option_block_code=offering.option_block_code,
        class_group_ids=await _audience(session, offering.id),
    )


async def get_offering_timetabling(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> schemas.OfferingTimetablingOut:
    _require_any(scope, "see a subject's timetabling")
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")
    return schemas.OfferingTimetablingOut(
        offering_id=offering.id,
        periods_per_week=offering.periods_per_week,
        session_length=offering.session_length,
        required_room_type=str(offering.required_room_type) if offering.required_room_type else None,
        preferred_room_id=offering.preferred_room_id,
        option_block_code=offering.option_block_code,
        class_group_ids=await _audience(session, offering.id),
    )


# ── Teachers' own constraints ───────────────────────────────────────────────


def _unavailability_view(u: TeacherUnavailability) -> schemas.UnavailabilityOut:
    return schemas.UnavailabilityOut(
        id=u.id, academic_period_id=u.academic_period_id, day_of_week=u.day_of_week, start_time=u.start_time,
        end_time=u.end_time, kind=str(u.kind), reason=u.reason,
    )


async def list_unavailability(session: AsyncSession, teacher_user_id: uuid.UUID) -> list[schemas.UnavailabilityOut]:
    rows = await session.scalars(
        select(TeacherUnavailability).where(TeacherUnavailability.teacher_user_id == teacher_user_id)
        .order_by(TeacherUnavailability.day_of_week, TeacherUnavailability.start_time)
    )
    return [_unavailability_view(u) for u in rows.all()]


async def replace_unavailability(
    session: AsyncSession, teacher_user_id: uuid.UUID, body: schemas.ReplaceUnavailability
) -> list[schemas.UnavailabilityOut]:
    from app.models.people import StaffProfile

    if await session.scalar(select(StaffProfile.user_id).where(StaffProfile.user_id == teacher_user_id)) is None:
        raise ProblemError("STATE_INVALID", "Only staff have times they cannot teach.")
    await session.execute(delete(TeacherUnavailability).where(TeacherUnavailability.teacher_user_id == teacher_user_id))
    for item in body.items:
        session.add(
            TeacherUnavailability(
                teacher_user_id=teacher_user_id, academic_period_id=item.academic_period_id, day_of_week=item.day_of_week,
                start_time=item.start_time, end_time=item.end_time, kind=AvailabilityKind(item.kind),
                reason=(item.reason or "").strip() or None,
            )
        )
    await session.flush()
    return await list_unavailability(session, teacher_user_id)


# ── Reading the timetable ───────────────────────────────────────────────────


@dataclass
class _Offerings:
    """Everything a view needs about a set of offerings, loaded at once."""

    offerings: dict[uuid.UUID, CourseOffering] = field(default_factory=dict)
    courses: dict[uuid.UUID, Course] = field(default_factory=dict)
    classes: dict[uuid.UUID, list[schemas.Named]] = field(default_factory=dict)
    teachers: dict[uuid.UUID, list[schemas.Named]] = field(default_factory=dict)


async def _load_offerings(session: AsyncSession, ids: set[uuid.UUID]) -> _Offerings:
    found = _Offerings()
    if not ids:
        return found
    for offering, course in (
        await session.execute(
            select(CourseOffering, Course).join(Course, Course.id == CourseOffering.course_id).where(CourseOffering.id.in_(ids))
        )
    ).all():
        found.offerings[offering.id] = offering
        found.courses[offering.id] = course
    for offering_id, class_id, name in (
        await session.execute(
            select(CourseOfferingAudience.course_offering_id, ClassGroup.id, ClassGroup.name)
            .join(ClassGroup, ClassGroup.id == CourseOfferingAudience.class_group_id)
            .where(CourseOfferingAudience.course_offering_id.in_(ids))
            .order_by(ClassGroup.name)
        )
    ).all():
        found.classes.setdefault(offering_id, []).append(schemas.Named(id=class_id, name=name))
    for offering_id, user_id, first, last in (
        await session.execute(
            select(CourseOfferingTeacher.course_offering_id, User.id, User.first_name, User.last_name)
            .join(User, User.id == CourseOfferingTeacher.teacher_user_id)
            .where(CourseOfferingTeacher.course_offering_id.in_(ids), CourseOfferingTeacher.unassigned_at.is_(None))
            .order_by(User.last_name)
        )
    ).all():
        found.teachers.setdefault(offering_id, []).append(schemas.Named(id=user_id, name=f"{first} {last}"))
    return found


async def _entry_views(session: AsyncSession, entries: list[TimetableEntry]) -> list[schemas.EntryOut]:
    loaded = await _load_offerings(session, {e.course_offering_id for e in entries})
    rooms = {
        r.id: r for r in (await session.scalars(select(Room).where(Room.id.in_({e.room_id for e in entries if e.room_id})))).all()
    }
    views = []
    for e in entries:
        course = loaded.courses[e.course_offering_id]
        offering = loaded.offerings[e.course_offering_id]
        room = rooms.get(e.room_id) if e.room_id else None
        views.append(
            schemas.EntryOut(
                id=e.id,
                offering_id=e.course_offering_id,
                course_name=offering.display_name or course.name,
                course_code=course.code,
                class_groups=loaded.classes.get(e.course_offering_id, []),
                teachers=loaded.teachers.get(e.course_offering_id, []),
                day_of_week=e.day_of_week,
                start_time=e.start_time,
                end_time=e.end_time,
                bell_slot_id=e.bell_slot_id,
                room=schemas.Named(id=room.id, name=f"{room.code} {room.name}") if room else None,
                is_locked=e.is_locked,
                source=str(e.source),
                notes=e.notes,
                version=e.version,
                valid_from=e.valid_from,
                valid_to=e.valid_to,
            )
        )
    return views


async def _live_entries(session: AsyncSession, timetable_id: uuid.UUID) -> list[TimetableEntry]:
    return list(
        (
            await session.scalars(
                select(TimetableEntry)
                .where(TimetableEntry.timetable_id == timetable_id, TimetableEntry.valid_to.is_(None))
                .order_by(TimetableEntry.day_of_week, TimetableEntry.start_time)
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def view(session: AsyncSession, scope: AccessScope, academic_period_id: uuid.UUID) -> schemas.TimetableOut:
    _require_any(scope, "see the timetable")
    timetable = await session.scalar(select(Timetable).where(Timetable.academic_period_id == academic_period_id))
    if timetable is None:
        raise ProblemError.not_found("The timetable for that term")
    return await _timetable_view(session, timetable)


async def _timetable_view(session: AsyncSession, timetable: Timetable) -> schemas.TimetableOut:
    await session.refresh(timetable)
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    schedule = await session.get(BellSchedule, timetable.bell_schedule_id)
    assert period is not None and schedule is not None
    entries = await _live_entries(session, timetable.id)
    offering_ids = set(
        (await session.scalars(select(CourseOffering.id).where(CourseOffering.academic_period_id == period.id))).all()
    )
    loaded = await _load_offerings(session, offering_ids)
    slots = (await session.scalars(select(BellScheduleSlot).where(BellScheduleSlot.bell_schedule_id == schedule.id))).all()
    placed: dict[uuid.UUID, int] = {}
    for e in entries:
        covered = sum(
            1 for s in slots
            if s.day_of_week == e.day_of_week and s.slot_type == BellSlotType.TEACHING
            and s.start_time >= e.start_time and s.end_time <= e.end_time
        )
        placed[e.course_offering_id] = placed.get(e.course_offering_id, 0) + covered
    offerings = sorted(
        (
            schemas.OfferingToPlace(
                offering_id=o.id,
                course_name=o.display_name or loaded.courses[o.id].name,
                course_code=loaded.courses[o.id].code,
                section_code=o.section_code,
                class_groups=loaded.classes.get(o.id, []),
                teachers=loaded.teachers.get(o.id, []),
                periods_per_week=o.periods_per_week,
                session_length=o.session_length,
                placed=placed.get(o.id, 0),
                required_room_type=str(o.required_room_type) if o.required_room_type else None,
                preferred_room_id=o.preferred_room_id,
                option_block_code=o.option_block_code,
            )
            for o in loaded.offerings.values()
        ),
        key=lambda x: (x.class_groups[0].name if x.class_groups else "~", x.course_name),
    )
    return schemas.TimetableOut(
        id=timetable.id,
        academic_period_id=period.id,
        period_name=period.name,
        level_id=period.level_id,
        status=str(timetable.status),
        current_version=timetable.current_version,
        has_unpublished_changes=timetable.has_unpublished_changes,
        published_at=timetable.published_at,
        bell_schedule=await _schedule_view(session, schedule),
        entries=await _entry_views(session, entries),
        offerings=offerings,
    )


async def start(session: AsyncSession, scope: AccessScope, body: schemas.StartTimetable) -> schemas.TimetableOut:
    _require_any(scope, "start a timetable")
    period = await session.get(AcademicPeriod, body.academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")
    if await session.scalar(select(Timetable.id).where(Timetable.academic_period_id == period.id)):
        raise ProblemError("STATE_INVALID", "That term already has a timetable.")
    if body.bell_schedule_id:
        schedule = await session.get(BellSchedule, body.bell_schedule_id)
        if schedule is None or schedule.level_id != period.level_id:
            raise ProblemError.not_found("That bell schedule")
    else:
        schedule = await session.scalar(
            select(BellSchedule).where(BellSchedule.level_id == period.level_id, BellSchedule.is_default.is_(True))
        )
        if schedule is None:
            raise ProblemError("STATE_INVALID", "Set up this level's bell schedule first: the periods of the school day.")
    timetable = Timetable(academic_period_id=period.id, bell_schedule_id=schedule.id, status=TimetableStatus.DRAFT)
    session.add(timetable)
    await session.flush()
    return await _timetable_view(session, timetable)


# ── Checking a placement ────────────────────────────────────────────────────


@dataclass
class _Place:
    """Where a lesson would go."""

    offering: CourseOffering
    day: int
    start: dt.time
    end: dt.time
    first_slot: uuid.UUID
    slots: int
    room_id: uuid.UUID | None
    #: Entries to look past: the one being moved, or both of a swap.
    ignore: set[uuid.UUID] = field(default_factory=set)


async def _run(
    session: AsyncSession, timetable: Timetable, start_slot_id: uuid.UUID, length: int
) -> tuple[int, dt.time, dt.time, int] | schemas.Conflict:
    """From a first slot, the teaching slots a lesson of this length covers."""
    first = await session.get(BellScheduleSlot, start_slot_id)
    if first is None or first.bell_schedule_id != timetable.bell_schedule_id:
        raise ProblemError.not_found("That bell slot")
    day = (
        await session.scalars(
            select(BellScheduleSlot).where(
                BellScheduleSlot.bell_schedule_id == timetable.bell_schedule_id, BellScheduleSlot.day_of_week == first.day_of_week
            ).order_by(BellScheduleSlot.start_time)
        )
    ).all()
    at = next(i for i, s in enumerate(day) if s.id == first.id)
    covered = day[at : at + length]
    blocked = next((s for s in covered if s.slot_type != BellSlotType.TEACHING), None)
    if len(covered) < length or blocked is not None:
        what = (blocked.label or str(blocked.slot_type).title()) if blocked else "the end of the day"
        return schemas.Conflict(
            type="OUTSIDE_BELL_SCHEDULE",
            resource=schemas.ConflictResource(kind="OFFERING", id=None, name="Bell schedule"),
            message=(
                f"{'That is not a teaching period' if length == 1 else f'A lesson of {length} periods from there'}"
                f" would run into {what.lower() if blocked else what}."
            ),
        )
    return first.day_of_week, covered[0].start_time, covered[-1].end_time, len(covered)


async def check(session: AsyncSession, timetable: Timetable, place: _Place) -> tuple[list[schemas.Conflict], list[schemas.SoftWarning]]:
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    assert period is not None
    lo, hi = _week(place.day, place.start, place.end)
    loaded = await _load_offerings(session, {place.offering.id})
    teachers = loaded.teachers.get(place.offering.id, [])
    classes = loaded.classes.get(place.offering.id, [])
    conflicts: list[schemas.Conflict] = []
    warnings: list[schemas.SoftWarning] = []

    room = None
    if place.room_id:
        room = await session.get(Room, place.room_id)
        if room is None or not room.is_active:
            raise ProblemError.not_found("That room")

    resources: list[tuple[str, uuid.UUID, str]] = [("TEACHER", t.id, t.name) for t in teachers]
    resources += [("CLASS_GROUP", c.id, c.name) for c in classes]
    if room is not None and not room.is_shared_space:
        resources.append(("ROOM", room.id, f"{room.code} {room.name}"))

    if resources:
        rows = (
            await session.execute(
                text(
                    "SELECT b.resource_type, b.resource_id, b.parallel_key, e.id AS entry_id, e.day_of_week, "
                    "e.start_time, e.end_time, e.course_offering_id "
                    "FROM timetable_resource_bookings b JOIN timetable_entries e ON e.id = b.timetable_entry_id "
                    "WHERE b.resource_id = ANY(:ids) AND b.week_minutes && int4range(:lo, :hi) "
                    "AND b.effective_dates && daterange(:s, :e, '[]') AND NOT (e.id = ANY(:ignore))"
                ),
                {
                    "ids": [r[1] for r in resources], "lo": lo, "hi": hi, "s": period.start_date, "e": period.end_date,
                    "ignore": list(place.ignore) or [uuid.UUID(int=0)],
                },
            )
        ).all()
        theirs = await _load_offerings(session, {r.course_offering_id for r in rows})
        names = {(kind, rid): name for kind, rid, name in resources}
        block = place.offering.option_block_code
        for r in rows:
            name = names.get((r.resource_type, r.resource_id))
            if name is None:
                continue
            other = theirs.offerings[r.course_offering_id]
            # Parallel electives of one block share a class's time (A18).
            if r.resource_type == "CLASS_GROUP" and block and other.option_block_code == block:
                continue
            course = other.display_name or theirs.courses[r.course_offering_id].name
            other_class = ", ".join(c.name for c in theirs.classes.get(r.course_offering_id, [])) or None
            existing = schemas.ConflictExisting(
                entry_id=r.entry_id, class_group=other_class, course=course, day=DAYS[r.day_of_week].upper(),
                start_time=r.start_time, end_time=r.end_time,
            )
            at = f"{DAYS[r.day_of_week]} {_hhmm(r.start_time)}"
            kind, message = {
                "TEACHER": ("TEACHER_DOUBLE_BOOKED", f"{name} is already teaching {other_class or ''} {course} at {at}."),
                "CLASS_GROUP": ("CLASS_DOUBLE_BOOKED", f"{name} already has {course} at {at}."),
                "ROOM": ("ROOM_DOUBLE_BOOKED", f"{name} is already used for {other_class or ''} {course} at {at}."),
            }[r.resource_type]
            conflicts.append(
                schemas.Conflict(
                    type=kind,
                    resource=schemas.ConflictResource(kind=r.resource_type, id=r.resource_id, name=name),
                    existing=existing,
                    message=" ".join(message.split()),
                )
            )

    if room is not None:
        size = await session.scalar(
            select(func.count()).where(
                CourseEnrollment.course_offering_id == place.offering.id, CourseEnrollment.status == CourseEnrollmentStatus.REGISTERED
            )
        )
        if size and size > room.capacity:
            conflicts.append(
                schemas.Conflict(
                    type="ROOM_CAPACITY_EXCEEDED",
                    resource=schemas.ConflictResource(kind="ROOM", id=room.id, name=f"{room.code} {room.name}"),
                    message=f"{room.code} seats {room.capacity}; {size} pupils take this subject.",
                )
            )
        if room.restricted_level_id and room.restricted_level_id != place.offering.level_id:
            conflicts.append(
                schemas.Conflict(
                    type="ROOM_NOT_AVAILABLE",
                    resource=schemas.ConflictResource(kind="ROOM", id=room.id, name=f"{room.code} {room.name}"),
                    message=f"{room.code} is kept for another level.",
                )
            )
        if place.offering.required_room_type and place.offering.required_room_type != room.room_type:
            warnings.append(
                schemas.SoftWarning(
                    type="ROOM_TYPE_MISMATCH",
                    message=f"This subject asks for a {str(place.offering.required_room_type).replace('_', ' ').lower()}; {room.code} is not one.",
                )
            )

    if teachers:
        for u in (
            await session.scalars(
                select(TeacherUnavailability).where(
                    TeacherUnavailability.teacher_user_id.in_([t.id for t in teachers]),
                    TeacherUnavailability.day_of_week == place.day,
                    TeacherUnavailability.start_time < place.end,
                    TeacherUnavailability.end_time > place.start,
                    (TeacherUnavailability.academic_period_id.is_(None)) | (TeacherUnavailability.academic_period_id == period.id),
                )
            )
        ).all():
            who = next(t.name for t in teachers if t.id == u.teacher_user_id)
            span = f"{_hhmm(u.start_time)}–{_hhmm(u.end_time)}"
            if u.kind == AvailabilityKind.UNAVAILABLE:
                conflicts.append(
                    schemas.Conflict(
                        type="TEACHER_UNAVAILABLE",
                        resource=schemas.ConflictResource(kind="TEACHER", id=u.teacher_user_id, name=who),
                        message=f"{who} cannot teach on {DAYS[place.day]} {span}{f' ({u.reason})' if u.reason else ''}.",
                    )
                )
            else:
                warnings.append(
                    schemas.SoftWarning(type="TEACHER_PREFERS_NOT", message=f"{who} would rather not teach on {DAYS[place.day]} {span}.")
                )
    else:
        warnings.append(schemas.SoftWarning(type="NO_TEACHER", message="No teacher is assigned to this subject yet."))
    if not classes:
        warnings.append(
            schemas.SoftWarning(type="NO_CLASS", message="This subject is not set to a class, so class clashes cannot be checked.")
        )

    mine = [
        e for e in await _live_entries(session, timetable.id)
        if e.course_offering_id == place.offering.id and e.id not in place.ignore
    ]
    if any(e.day_of_week == place.day for e in mine):
        warnings.append(schemas.SoftWarning(type="SAME_SUBJECT_TWICE_A_DAY", message=f"This subject already has a lesson on {DAYS[place.day]}."))
    slots_now = 0
    for e in mine:
        slots_now += await _covered(session, timetable, e)
    if slots_now + place.slots > place.offering.periods_per_week:
        warnings.append(
            schemas.SoftWarning(
                type="MORE_THAN_PERIODS_PER_WEEK",
                message=f"That makes {slots_now + place.slots} periods a week; the subject has {place.offering.periods_per_week}.",
            )
        )
    return conflicts, warnings


async def _covered(session: AsyncSession, timetable: Timetable, entry: TimetableEntry) -> int:
    return int(
        await session.scalar(
            select(func.count()).where(
                BellScheduleSlot.bell_schedule_id == timetable.bell_schedule_id,
                BellScheduleSlot.day_of_week == entry.day_of_week,
                BellScheduleSlot.slot_type == BellSlotType.TEACHING,
                BellScheduleSlot.start_time >= entry.start_time,
                BellScheduleSlot.end_time <= entry.end_time,
            )
        )
        or 0
    )


async def _timetable_for(session: AsyncSession, timetable_id: uuid.UUID) -> Timetable:
    timetable = await session.get(Timetable, timetable_id)
    if timetable is None:
        raise ProblemError.not_found("That timetable")
    return timetable


async def _placement(
    session: AsyncSession, timetable: Timetable, offering_id: uuid.UUID, start_slot_id: uuid.UUID, room_id: uuid.UUID | None,
    ignore: set[uuid.UUID],
) -> _Place | schemas.Conflict:
    offering = await session.get(CourseOffering, offering_id)
    if offering is None or offering.academic_period_id != timetable.academic_period_id:
        raise ProblemError.not_found("That subject")
    run = await _run(session, timetable, start_slot_id, offering.session_length)
    if isinstance(run, schemas.Conflict):
        return run
    day, start, end, slots = run
    return _Place(offering=offering, day=day, start=start, end=end, first_slot=start_slot_id, slots=slots, room_id=room_id, ignore=ignore)


def _refuse(conflicts: list[schemas.Conflict]) -> ProblemError:
    return ProblemError(
        "SCHEDULING_CONFLICT",
        conflicts[0].message if len(conflicts) == 1 else f"That clashes in {len(conflicts)} ways: {conflicts[0].message}",
        extensions={"conflicts": [c.model_dump(by_alias=True, mode="json") for c in conflicts]},
    )


async def validate(session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, body: schemas.PlaceEntry) -> schemas.ValidationOut:
    """The dry run behind "can it go here?". Writes nothing."""
    _require_any(scope, "check a timetable change")
    timetable = await _timetable_for(session, timetable_id)
    ignore = {body.except_entry_id} if body.except_entry_id else set()
    place = await _placement(session, timetable, body.course_offering_id, body.start_slot_id, body.room_id, ignore)
    if isinstance(place, schemas.Conflict):
        return schemas.ValidationOut(ok=False, conflicts=[place], warnings=[])
    conflicts, warnings = await check(session, timetable, place)
    return schemas.ValidationOut(ok=not conflicts, conflicts=conflicts, warnings=warnings)


async def _write(session: AsyncSession, entry: TimetableEntry, timetable: Timetable, place: _Place) -> None:
    """Writes, and if the backstop fires (a race), refuses with what clashes now."""
    timetable.has_unpublished_changes = True
    try:
        await session.flush()
    except IntegrityError as error:
        if not _exclusion(error):
            raise
        await session.rollback()
        conflicts, _ = await check(session, timetable, place)
        raise _refuse(conflicts or [
            schemas.Conflict(
                type="CLASH", resource=schemas.ConflictResource(kind="OFFERING", id=None, name="Timetable"),
                message="Someone placed a clashing lesson at the same moment. Reload and try again.",
            )
        ]) from error


async def place(
    session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, body: schemas.PlaceEntry, by: uuid.UUID
) -> schemas.PlacedOut:
    _require_any(scope, "change the timetable")
    timetable = await _timetable_for(session, timetable_id)
    place = await _placement(session, timetable, body.course_offering_id, body.start_slot_id, body.room_id, set())
    if isinstance(place, schemas.Conflict):
        raise _refuse([place])
    conflicts, warnings = await check(session, timetable, place)
    if conflicts:
        raise _refuse(conflicts)
    entry = TimetableEntry(
        timetable_id=timetable.id, course_offering_id=place.offering.id, day_of_week=place.day, start_time=place.start,
        end_time=place.end, bell_slot_id=place.first_slot, room_id=place.room_id, is_locked=False, source=EntrySource.MANUAL,
        notes=(body.notes or "").strip() or None, created_by=by, version=1,
    )
    session.add(entry)
    await _write(session, entry, timetable, place)
    return schemas.PlacedOut(entry=(await _entry_views(session, [entry]))[0], warnings=warnings)


async def _entry_in(session: AsyncSession, timetable: Timetable, entry_id: uuid.UUID, version: int | None = None) -> TimetableEntry:
    entry = await session.get(TimetableEntry, entry_id)
    if entry is None or entry.timetable_id != timetable.id or entry.valid_to is not None:
        raise ProblemError.not_found("That lesson")
    if version is not None and entry.version != version:
        raise ProblemError.version_conflict("That lesson")
    return entry


async def move(
    session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, entry_id: uuid.UUID, body: schemas.MoveEntry, by: uuid.UUID
) -> schemas.PlacedOut:
    _require_any(scope, "change the timetable")
    timetable = await _timetable_for(session, timetable_id)
    entry = await _entry_in(session, timetable, entry_id, body.version)
    room_id = None if body.clear_room else (body.room_id if "room_id" in body.model_fields_set else entry.room_id)
    start_slot = body.start_slot_id or entry.bell_slot_id
    if start_slot is None:
        raise ProblemError("UNPROCESSABLE", "Say which period the lesson moves to.")
    place = await _placement(session, timetable, entry.course_offering_id, start_slot, room_id, {entry.id})
    if isinstance(place, schemas.Conflict):
        raise _refuse([place])
    conflicts, warnings = await check(session, timetable, place)
    if conflicts:
        raise _refuse(conflicts)
    entry.day_of_week, entry.start_time, entry.end_time = place.day, place.start, place.end
    entry.bell_slot_id, entry.room_id = place.first_slot, place.room_id
    if "notes" in body.model_fields_set:
        entry.notes = (body.notes or "").strip() or None
    entry.updated_by = by
    entry.version += 1
    await _write(session, entry, timetable, place)
    return schemas.PlacedOut(entry=(await _entry_views(session, [entry]))[0], warnings=warnings)


async def remove(session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, entry_id: uuid.UUID) -> None:
    _require_any(scope, "change the timetable")
    timetable = await _timetable_for(session, timetable_id)
    entry = await _entry_in(session, timetable, entry_id)
    if entry.is_locked:
        raise ProblemError("STATE_INVALID", "That lesson is pinned. Unpin it first.")
    await session.delete(entry)
    timetable.has_unpublished_changes = True
    await session.flush()


async def swap(
    session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, body: schemas.SwapEntries, by: uuid.UUID
) -> list[schemas.EntryOut]:
    """Each lesson to the other's slot, in one go: the constraint waits for both."""
    _require_any(scope, "change the timetable")
    timetable = await _timetable_for(session, timetable_id)
    a = await _entry_in(session, timetable, body.first.entry_id, body.first.version)
    b = await _entry_in(session, timetable, body.second.entry_id, body.second.version)
    if a.id == b.id or a.bell_slot_id is None or b.bell_slot_id is None:
        raise ProblemError("UNPROCESSABLE", "Choose two different lessons to swap.")
    ignore = {a.id, b.id}
    a_to = await _placement(session, timetable, a.course_offering_id, b.bell_slot_id, a.room_id, ignore)
    b_to = await _placement(session, timetable, b.course_offering_id, a.bell_slot_id, b.room_id, ignore)
    for p in (a_to, b_to):
        if isinstance(p, schemas.Conflict):
            raise _refuse([p])
    assert isinstance(a_to, _Place) and isinstance(b_to, _Place)
    # Each is checked looking past both old places; if their new places meet
    # each other, the constraint, checked once both have moved, says so.
    conflicts = (await check(session, timetable, a_to))[0] + (await check(session, timetable, b_to))[0]
    if conflicts:
        raise _refuse(conflicts)
    await session.execute(text("SET CONSTRAINTS timetable_no_double_booking DEFERRED"))
    for entry, to in ((a, a_to), (b, b_to)):
        entry.day_of_week, entry.start_time, entry.end_time, entry.bell_slot_id = to.day, to.start, to.end, to.first_slot
        entry.updated_by = by
        entry.version += 1
    timetable.has_unpublished_changes = True
    try:
        await session.flush()
        await session.execute(text("SET CONSTRAINTS timetable_no_double_booking IMMEDIATE"))
    except IntegrityError as error:
        await session.rollback()
        if _exclusion(error):
            raise ProblemError("SCHEDULING_CONFLICT", "Those two lessons cannot change places: they would clash with each other.") from error
        raise
    return await _entry_views(session, [a, b])


async def lock(
    session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, entry_id: uuid.UUID, locked: bool
) -> schemas.EntryOut:
    _require_any(scope, "pin lessons")
    timetable = await _timetable_for(session, timetable_id)
    entry = await _entry_in(session, timetable, entry_id)
    entry.is_locked = locked
    entry.version += 1
    await session.flush()
    return (await _entry_views(session, [entry]))[0]


# ── Publishing, and the published timetable ─────────────────────────────────


async def publish(
    session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID, body: schemas.Publish, by: uuid.UUID
) -> schemas.VersionOut:
    """Snapshots the timetable as it stands. Teachers, pupils and parents see
    this, and the registers follow it: its lessons are dated at once.

    The snapshot keeps lessons that end in the days ahead as well as those
    running on: applied after the term began, a timetable's old lessons run
    until the day before its new ones start.
    """
    _require_any(scope, "publish the timetable")
    timetable = await _timetable_for(session, timetable_id)
    rows = await session.scalars(
        select(TimetableEntry)
        .where(
            TimetableEntry.timetable_id == timetable.id,
            TimetableEntry.valid_to.is_(None) | (TimetableEntry.valid_to >= dated._today()),
        )
        .order_by(TimetableEntry.day_of_week, TimetableEntry.start_time, TimetableEntry.valid_from.nulls_first())
    )
    entries = await _entry_views(session, list(rows.all()))
    if not entries:
        raise ProblemError("STATE_INVALID", "There are no lessons to publish yet.")
    now = dt.datetime.now(dt.UTC)
    timetable.current_version += 1
    version = TimetableVersion(
        timetable_id=timetable.id,
        version=timetable.current_version,
        snapshot={"entries": [e.model_dump(by_alias=True, mode="json") for e in entries]},
        change_summary=(body.change_summary or "").strip() or None,
        published_by=by,
    )
    session.add(version)
    timetable.status = TimetableStatus.PUBLISHED
    timetable.published_at = now
    timetable.published_by = by
    timetable.has_unpublished_changes = False
    await session.flush()
    await dated.date_lessons(session, timetable.id)
    await session.refresh(version)
    publisher = await session.get(User, by)
    return schemas.VersionOut(
        version=version.version, published_at=version.created_at,
        published_by_name=f"{publisher.first_name} {publisher.last_name}" if publisher else "Someone",
        change_summary=version.change_summary, lessons=len(entries),
    )


async def versions(session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID) -> list[schemas.VersionOut]:
    _require_any(scope, "see timetable history")
    rows = (
        await session.execute(
            select(TimetableVersion, User.first_name, User.last_name)
            .join(User, User.id == TimetableVersion.published_by)
            .where(TimetableVersion.timetable_id == timetable_id)
            .order_by(TimetableVersion.version.desc())
        )
    ).all()
    return [
        schemas.VersionOut(
            version=v.version, published_at=v.created_at, published_by_name=f"{first} {last}",
            change_summary=v.change_summary, lessons=len(v.snapshot.get("entries", [])),
        )
        for v, first, last in rows
    ]


async def _published(session: AsyncSession, today: dt.date) -> list[tuple[AcademicPeriod, TimetableVersion]]:
    """The latest published version of each timetable whose term is running,
    or, between terms, of the most recent terms."""
    rows = (
        await session.execute(
            select(AcademicPeriod, TimetableVersion)
            .join(Timetable, Timetable.academic_period_id == AcademicPeriod.id)
            .join(
                TimetableVersion,
                (TimetableVersion.timetable_id == Timetable.id) & (TimetableVersion.version == Timetable.current_version),
            )
            .where(Timetable.current_version > 0)
            .order_by(AcademicPeriod.start_date.desc())
        )
    ).all()
    running = [(p, v) for p, v in rows if p.start_date <= today <= p.end_date]
    if running:
        return running
    if not rows:
        return []
    latest = rows[0][0].start_date
    return [(p, v) for p, v in rows if p.start_date == latest]


def _lessons(versions: list[tuple[AcademicPeriod, TimetableVersion]], keep) -> schemas.OwnTimetableOut:
    """The week as it is today: of a lesson ending and the one replacing it,
    whichever runs today (or, outside the term, on its nearest day)."""
    today = dated._today()
    lessons = []
    for period, version in versions:
        day = min(max(today, period.start_date), period.end_date)
        for e in version.snapshot.get("entries", []):
            if keep(e) and dated.in_effect(e, day):
                lessons.append(
                    schemas.Lesson(
                        day_of_week=e["dayOfWeek"],
                        start_time=dt.time.fromisoformat(e["startTime"]),
                        end_time=dt.time.fromisoformat(e["endTime"]),
                        course_name=e["courseName"],
                        course_code=e["courseCode"],
                        class_groups=[c["name"] for c in e.get("classGroups", [])],
                        teachers=[t["name"] for t in e.get("teachers", [])],
                        room=(e.get("room") or {}).get("name"),
                    )
                )
    lessons.sort(key=lambda x: (x.day_of_week, x.start_time))
    first = versions[0] if versions else None
    return schemas.OwnTimetableOut(
        period_name=first[0].name if first else None,
        version=first[1].version if first else None,
        published_at=first[1].created_at if first else None,
        lessons=lessons,
    )


async def own(session: AsyncSession, user_id: uuid.UUID, base_role: str) -> schemas.OwnTimetableOut:
    """A teacher's lessons, or a pupil's, from the published timetable."""
    from app.academic.structure import _today
    from app.models.people import Student

    published = await _published(session, _today())
    if base_role == "STUDENT":
        student_id = await session.scalar(select(Student.id).where(Student.user_id == user_id))
        return await for_pupil(session, student_id, published) if student_id else _lessons([], lambda e: False)
    me = str(user_id)
    return _lessons(published, lambda e: any(t["id"] == me for t in e.get("teachers", [])))


async def for_pupil(session: AsyncSession, student_id: uuid.UUID, published=None) -> schemas.OwnTimetableOut:
    from app.academic.structure import _today

    if published is None:
        published = await _published(session, _today())
    taking = {
        str(o)
        for o in (
            await session.scalars(
                select(CourseEnrollment.course_offering_id).where(
                    CourseEnrollment.student_id == student_id, CourseEnrollment.status == CourseEnrollmentStatus.REGISTERED
                )
            )
        ).all()
    }
    return _lessons(published, lambda e: e["offeringId"] in taking)
