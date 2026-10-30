"""Timetable generation — API §12 and §4.5, schema §11, stage T2.

Generate, review, apply. A run is asked for (202) and made once the response
has gone: the problem is read from the database, the solver (solver.py) works
on it in a thread, and what it proposes is written to the run. Nothing live
changes until someone has looked at the proposal and applied it.

WHAT A RUN REPLACES. Every lesson of the subjects in its scope, except pinned
ones: those stay, and the subject needs that many fewer periods. Everything
else stays where it is and is worked around: the term's other subjects, and
whatever the same teachers, classes and rooms have elsewhere (A17).

APPLYING. Once the term has started, the lessons replaced end the day before
the run applies from and the new ones begin that day, so what was taught
stays on record as it was. Before the term starts the old ones are simply
taken off. If the lessons a run would replace have changed since it was
made, applying is refused: generate again. Anything else that now clashes is
caught by the bookings' exclusion constraint and refused the same way.
Applying twice is applying once: the second answers what the first did.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import logging
import secrets
import time
import uuid
from dataclasses import dataclass

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import AcademicPeriod, CourseEnrollment, CourseOffering, CourseOfferingTeacher
from app.models.enums import (
    AvailabilityKind,
    BellSlotType,
    CourseEnrollmentStatus,
    EntrySource,
    GenerationScope,
    GenerationStatus,
)
from app.models.identity import User
from app.models.timetable import (
    BellScheduleSlot,
    CourseOfferingAudience,
    Room,
    TeacherUnavailability,
    Timetable,
    TimetableEntry,
    TimetableGenerationRun,
)
from app.timetable import schemas, solver
from app.timetable.service import (
    DAYS,
    _exclusion,
    _hhmm,
    _live_entries,
    _load_offerings,
    _minutes,
    _require_any,
    _timetable_for,
    _week,
)

logger = logging.getLogger("sms.timetable")

#: A run still QUEUED or RUNNING after this long was lost: the server stopped.
STALE_AFTER = dt.timedelta(minutes=10)
#: The solver stops at its time limit, or after this many attempts.
MAX_ATTEMPTS = 500

UNPLACED = {
    "TEACHER_BUSY": "its teacher has no free time of that length left",
    "CLASS_BUSY": "the class has no free time of that length left",
    "TEACHER_UNAVAILABLE": "its teacher cannot teach at the times still free",
    "NO_ROOM": "no room of the kind it needs is free when it could go",
    "WEEK_FULL": "the week has no free time left for it",
    "NO_SLOTS": "the school day has no run of periods that long without a break",
}


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _today() -> dt.date:
    from app.academic.structure import _today as today

    return today()


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _lesson(length: int) -> str:
    return {1: "A lesson", 2: "A double period"}.get(length, f"A {length}-period lesson")


# ── What a run is about ─────────────────────────────────────────────────────


async def _teaching_slots(session: AsyncSession, timetable: Timetable) -> list[solver.Slot]:
    """The week's teaching periods. A break, or the end of a day, ends a run:
    a double period is never split across one."""
    rows = (
        await session.scalars(
            select(BellScheduleSlot)
            .where(BellScheduleSlot.bell_schedule_id == timetable.bell_schedule_id)
            .order_by(BellScheduleSlot.day_of_week, BellScheduleSlot.start_time)
        )
    ).all()
    slots: list[solver.Slot] = []
    run, day = 0, None
    for s in rows:
        if s.day_of_week != day:
            run, day = run + 1, s.day_of_week
        if s.slot_type != BellSlotType.TEACHING:
            run += 1
            continue
        slots.append(solver.Slot(str(s.id), s.day_of_week, _minutes(s.start_time), _minutes(s.end_time), run))
    return slots


def _covers(slots: list[solver.Slot], entry: TimetableEntry) -> int:
    start, end = _minutes(entry.start_time), _minutes(entry.end_time)
    return sum(1 for s in slots if s.day == entry.day_of_week and s.start >= start and s.end <= end)


async def _in_scope(
    session: AsyncSession, period: AcademicPeriod, scope: GenerationScope, ids: list[uuid.UUID]
) -> list[uuid.UUID]:
    """The term's subjects a run is for. Each class, teacher or subject named
    must have something this term: a name that matches nothing is a mistake."""
    of_term = CourseOffering.academic_period_id == period.id
    if scope == GenerationScope.FULL:
        return list((await session.scalars(select(CourseOffering.id).where(of_term).order_by(CourseOffering.id))).all())
    if scope == GenerationScope.OFFERINGS:
        rows = [(o, o) for o in (await session.scalars(select(CourseOffering.id).where(of_term, CourseOffering.id.in_(ids)))).all()]
        noun = "subjects are"
    elif scope == GenerationScope.CLASS_GROUPS:
        rows = (
            await session.execute(
                select(CourseOfferingAudience.course_offering_id, CourseOfferingAudience.class_group_id)
                .join(CourseOffering, CourseOffering.id == CourseOfferingAudience.course_offering_id)
                .where(of_term, CourseOfferingAudience.class_group_id.in_(ids))
            )
        ).all()
        noun = "classes have no subjects"
    else:
        rows = (
            await session.execute(
                select(CourseOfferingTeacher.course_offering_id, CourseOfferingTeacher.teacher_user_id)
                .join(CourseOffering, CourseOffering.id == CourseOfferingTeacher.course_offering_id)
                .where(of_term, CourseOfferingTeacher.teacher_user_id.in_(ids), CourseOfferingTeacher.unassigned_at.is_(None))
            )
        ).all()
        noun = "teachers teach nothing"
    missing = set(ids) - {named for _, named in rows}
    if missing:
        what = noun if scope != GenerationScope.OFFERINGS else "subjects are not"
        raise ProblemError(
            "UNPROCESSABLE",
            f"{len(missing)} of those {what} {'taught ' if scope == GenerationScope.OFFERINGS else ''}this term.",
        )
    return sorted({offering for offering, _ in rows})


def _basis(entries: list[TimetableEntry]) -> list[str]:
    """What the run was made around, to tell at apply time whether it still is."""
    return sorted(f"{e.id}:{e.version}:{int(e.is_locked)}" for e in entries)


@dataclass
class _Built:
    problem: solver.Problem
    offerings: list[uuid.UUID]
    replaces: int
    basis: list[str]
    #: What was found while reading, before any solving.
    concerns: list[dict]


async def _build(session: AsyncSession, timetable: Timetable, run: TimetableGenerationRun) -> _Built:
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    assert period is not None
    today = _today()
    # Bookings that have ended are no obstacle: only from today (or the start
    # of the term) to its end.
    window_from = max(period.start_date, today) if today <= period.end_date else period.start_date
    slots = await _teaching_slots(session, timetable)
    offering_ids = await _in_scope(session, period, run.scope, list(run.scope_ids))
    mine = set(offering_ids)
    loaded = await _load_offerings(session, mine)
    live = [e for e in await _live_entries(session, timetable.id) if e.course_offering_id in mine]
    replaced = [e for e in live if not e.is_locked]
    pinned: dict[uuid.UUID, int] = {}
    for e in live:
        if e.is_locked:
            pinned[e.course_offering_id] = pinned.get(e.course_offering_id, 0) + _covers(slots, e)
    sizes = dict(
        (
            await session.execute(
                select(CourseEnrollment.course_offering_id, func.count())
                .where(CourseEnrollment.course_offering_id.in_(mine), CourseEnrollment.status == CourseEnrollmentStatus.REGISTERED)
                .group_by(CourseEnrollment.course_offering_id)
            )
        ).all()
    ) if mine else {}

    needs: list[solver.Need] = []
    concerns: list[dict] = []
    for oid in offering_ids:
        o = loaded.offerings[oid]
        lengths = solver.lesson_lengths(o.periods_per_week - pinned.get(oid, 0), o.session_length)
        if not lengths:
            continue
        teachers = tuple(str(t.id) for t in loaded.teachers.get(oid, []))
        classes = tuple(str(c.id) for c in loaded.classes.get(oid, []))
        if not teachers:
            concerns.append({"type": "NO_TEACHER", "offeringId": str(oid)})
        if not classes:
            concerns.append({"type": "NO_CLASS", "offeringId": str(oid)})
        needs.append(
            solver.Need(
                offering_id=str(oid),
                name=o.display_name or loaded.courses[oid].name,
                classes=classes,
                teachers=teachers,
                block=o.option_block_code,
                lessons=lengths,
                room_type=str(o.required_room_type) if o.required_room_type else None,
                preferred_room=str(o.preferred_room_id) if o.preferred_room_id else None,
                size=int(sizes.get(oid, 0)),
            )
        )

    rooms = [
        solver.Room(str(r.id), str(r.room_type), r.capacity, r.is_shared_space)
        for r in (
            await session.scalars(
                select(Room).where(
                    Room.is_active.is_(True),
                    Room.restricted_level_id.is_(None) | (Room.restricted_level_id == period.level_id),
                )
            )
        ).all()
    ]
    teacher_ids = {t for n in needs for t in n.teachers}
    resource_ids = teacher_ids | {c for n in needs for c in n.classes} | {r.id for r in rooms}
    busy: dict[tuple[str, str], list[solver.Busy]] = {}
    if resource_ids:
        for r in (
            await session.execute(
                text(
                    "SELECT b.resource_type, b.resource_id, lower(b.week_minutes) AS lo, upper(b.week_minutes) AS hi, "
                    "e.timetable_id, o.option_block_code "
                    "FROM timetable_resource_bookings b "
                    "JOIN timetable_entries e ON e.id = b.timetable_entry_id "
                    "JOIN course_offerings o ON o.id = e.course_offering_id "
                    "WHERE b.resource_id = ANY(:ids) AND b.effective_dates && daterange(:s, :e, '[]') "
                    "AND NOT (e.id = ANY(:replaced))"
                ),
                {
                    "ids": [uuid.UUID(x) for x in resource_ids], "s": window_from, "e": period.end_date,
                    "replaced": [e.id for e in replaced] or [uuid.UUID(int=0)],
                },
            )
        ).all():
            # Block mates share a class's time only on the same timetable (A18).
            block = r.option_block_code if r.resource_type == "CLASS_GROUP" and r.timetable_id == timetable.id else None
            busy.setdefault((r.resource_type, str(r.resource_id)), []).append(solver.Busy(r.lo, r.hi, block))

    unavailable: dict[str, list[tuple[int, int, bool]]] = {}
    if teacher_ids:
        for u in (
            await session.scalars(
                select(TeacherUnavailability).where(
                    TeacherUnavailability.teacher_user_id.in_([uuid.UUID(t) for t in teacher_ids]),
                    TeacherUnavailability.academic_period_id.is_(None) | (TeacherUnavailability.academic_period_id == period.id),
                )
            )
        ).all():
            lo, hi = _week(u.day_of_week, u.start_time, u.end_time)
            unavailable.setdefault(str(u.teacher_user_id), []).append((lo, hi, u.kind == AvailabilityKind.UNAVAILABLE))

    parameters = run.parameters or {}
    return _Built(
        problem=solver.Problem(
            slots=slots,
            needs=needs,
            rooms=rooms,
            busy=busy,
            unavailable=unavailable,
            seed=int(parameters.get("seed", 1)),
            time_limit=float(parameters.get("timeLimitSeconds", 8)),
            max_attempts=MAX_ATTEMPTS,
            max_per_day=int(parameters.get("maxPeriodsPerDay", 6)),
        ),
        offerings=offering_ids,
        replaces=len(replaced),
        basis=_basis(live),
        concerns=concerns,
    )


# ── Asking for a run, and making it ─────────────────────────────────────────


async def _expire_stale(session: AsyncSession, timetable_id: uuid.UUID) -> None:
    for run in (
        await session.scalars(
            select(TimetableGenerationRun).where(
                TimetableGenerationRun.timetable_id == timetable_id,
                TimetableGenerationRun.status.in_([GenerationStatus.QUEUED, GenerationStatus.RUNNING]),
                TimetableGenerationRun.created_at < _now() - STALE_AFTER,
            )
        )
    ).all():
        run.status = GenerationStatus.FAILED
        run.finished_at = _now()
        run.error = "It stopped before it finished, most likely because the server restarted. Generate again."
    await session.flush()


async def start(session: AsyncSession, scope: AccessScope, body: schemas.StartRun, by: uuid.UUID) -> schemas.RunOut:
    """Records the run, QUEUED. The router has it made once the response has gone."""
    _require_any(scope, "generate a timetable")
    timetable = await _timetable_for(session, body.timetable_id)
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    assert period is not None
    if not await _teaching_slots(session, timetable):
        raise ProblemError("STATE_INVALID", "The bell schedule has no teaching periods to place lessons in.")
    offerings = await _in_scope(session, period, GenerationScope(body.scope), body.scope_ids)
    if not offerings:
        raise ProblemError("STATE_INVALID", "This term has no subjects to timetable yet.")
    await _expire_stale(session, timetable.id)
    run = TimetableGenerationRun(
        timetable_id=timetable.id,
        scope=GenerationScope(body.scope),
        scope_ids=sorted(set(body.scope_ids)),
        status=GenerationStatus.QUEUED,
        parameters={
            "timeLimitSeconds": body.time_limit_seconds,
            "maxPeriodsPerDay": body.max_periods_per_day,
            "seed": body.seed if body.seed is not None else secrets.randbelow(1_000_000),
        },
        requested_by=by,
    )
    session.add(run)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if "timetable_generation_runs_one_active" in str(error.orig):
            raise ProblemError("STATE_INVALID", "This timetable is already being generated. Wait for that to finish.") from error
        raise
    await session.refresh(run)
    return await _view(session, run)


async def run_later(factory: async_sessionmaker[AsyncSession], run_id: uuid.UUID) -> None:
    """After the 202 has gone back. Whatever goes wrong is written on the run."""
    async with factory() as session:
        try:
            run = await session.get(TimetableGenerationRun, run_id)
            if run is None or run.status != GenerationStatus.QUEUED:
                return
            run.status = GenerationStatus.RUNNING
            run.started_at = _now()
            await session.commit()
            timetable = await session.get(Timetable, run.timetable_id)
            assert timetable is not None
            built = await _build(session, timetable, run)
            # The connection goes back to the pool while the solver works.
            await session.commit()
            began = time.monotonic()
            # The solver is pure Python and busy; off the event loop, other
            # requests are still answered while it works.
            solution = await asyncio.to_thread(solver.solve, built.problem)
            run.proposal = [
                {
                    "offeringId": p.offering_id, "dayOfWeek": p.day, "startSlotId": p.slot_id,
                    "startTime": _clock(p.start), "endTime": _clock(p.end), "roomId": p.room_id,
                }
                for p in solution.placements
            ]
            run.unplaced = [{"offeringId": u.offering_id, "length": u.length, "reason": u.reason} for u in solution.unplaced]
            run.warnings = built.concerns + [
                {
                    "type": c.type, "offeringId": c.offering_id, "teacherId": c.teacher, "day": c.day,
                    "start": _clock(c.start) if c.start is not None else None, "count": c.count,
                }
                for c in solution.concerns
            ]
            run.metrics = {
                "lessons": solution.lessons,
                "placed": solution.lessons - len(solution.unplaced),
                "penalty": solution.penalty,
                "attempts": solution.attempts,
                "durationMs": int((time.monotonic() - began) * 1000),
                "replaces": built.replaces,
                "offerings": [str(o) for o in built.offerings],
                "basis": built.basis,
            }
            run.status = GenerationStatus.PARTIAL if solution.unplaced else GenerationStatus.SUCCEEDED
            run.finished_at = _now()
            await session.commit()
        except Exception as error:  # noqa: BLE001 - written on the run for the person waiting on it
            logger.exception("timetable generation run %s failed", run_id)
            await session.rollback()
            async with factory() as record:
                run = await record.get(TimetableGenerationRun, run_id)
                if run is not None and run.status in (GenerationStatus.QUEUED, GenerationStatus.RUNNING):
                    run.status = GenerationStatus.FAILED
                    run.finished_at = _now()
                    run.error = (
                        error.detail if isinstance(error, ProblemError)
                        else "Something went wrong while making it. Try again; if it happens again, tell support."
                    )
                    await record.commit()


# ── Reading a run ───────────────────────────────────────────────────────────


async def _run_for(session: AsyncSession, run_id: uuid.UUID, *, lock: bool = False) -> TimetableGenerationRun:
    stmt = select(TimetableGenerationRun).where(TimetableGenerationRun.id == run_id).execution_options(populate_existing=True)
    run = await session.scalar(stmt.with_for_update() if lock else stmt)
    if run is None:
        raise ProblemError.not_found("That timetable run")
    return run


def _person(user: User | None) -> str:
    return f"{user.first_name} {user.last_name}" if user else "Someone"


async def _view(session: AsyncSession, run: TimetableGenerationRun) -> schemas.RunOut:
    proposal, unplaced, warnings = run.proposal or [], run.unplaced or [], run.warnings or []
    ids = {uuid.UUID(x["offeringId"]) for x in proposal + unplaced + warnings if x.get("offeringId")}
    loaded = await _load_offerings(session, ids)
    room_ids = {uuid.UUID(x["roomId"]) for x in proposal if x.get("roomId")}
    rooms = {r.id: r for r in (await session.scalars(select(Room).where(Room.id.in_(room_ids)))).all()} if room_ids else {}
    teacher_ids = {uuid.UUID(x["teacherId"]) for x in warnings if x.get("teacherId")}
    teachers = {u.id: u for u in (await session.scalars(select(User).where(User.id.in_(teacher_ids)))).all()} if teacher_ids else {}

    def course(oid: uuid.UUID) -> str:
        o = loaded.offerings.get(oid)
        return (o.display_name or loaded.courses[oid].name) if o else "A subject no longer offered"

    def described(oid: uuid.UUID) -> str:
        classes = ", ".join(c.name for c in loaded.classes.get(oid, []))
        return f"{course(oid)} ({classes})" if classes else course(oid)

    def warning(w: dict) -> schemas.SoftWarning:
        oid = uuid.UUID(w["offeringId"]) if w.get("offeringId") else None
        day = DAYS.get(w.get("day") or 0, "")
        teacher = _person(teachers.get(uuid.UUID(w["teacherId"]))) if w.get("teacherId") else ""
        message = {
            "NO_TEACHER": lambda: f"{described(oid)} has no teacher yet, so no teacher's other lessons were kept clear of it.",
            "NO_CLASS": lambda: f"{described(oid)} is not set to a class, so no class's other lessons were kept clear of it.",
            "SAME_SUBJECT_TWICE_A_DAY": lambda: f"{described(oid)} has {w['count']} lessons on {day}.",
            "TEACHER_PREFERS_NOT": lambda: f"{teacher} would rather not teach at {w['start']} on {day}; {described(oid)} is there.",
            "TEACHER_LONG_DAY": lambda: f"{teacher} has {w['count']} periods on {day}, more than the {(run.parameters or {}).get('maxPeriodsPerDay', 6)} asked for.",
        }.get(w["type"], lambda: w["type"].replace("_", " ").capitalize() + ".")()
        return schemas.SoftWarning(type=w["type"], message=message)

    metrics = run.metrics or {}
    requester = await session.get(User, run.requested_by)
    timetable = await _timetable_for(session, run.timetable_id)
    return schemas.RunOut(
        id=run.id,
        timetable_id=run.timetable_id,
        academic_period_id=timetable.academic_period_id,
        scope=str(run.scope),
        scope_ids=list(run.scope_ids or []),
        status=str(run.status),
        proposal=[
            schemas.ProposedLesson(
                offering_id=uuid.UUID(p["offeringId"]),
                course_name=course(uuid.UUID(p["offeringId"])),
                class_groups=loaded.classes.get(uuid.UUID(p["offeringId"]), []),
                teachers=loaded.teachers.get(uuid.UUID(p["offeringId"]), []),
                day_of_week=p["dayOfWeek"],
                start_time=dt.time.fromisoformat(p["startTime"]),
                end_time=dt.time.fromisoformat(p["endTime"]),
                start_slot_id=uuid.UUID(p["startSlotId"]),
                room=(
                    schemas.Named(id=room.id, name=f"{room.code} {room.name}")
                    if p.get("roomId") and (room := rooms.get(uuid.UUID(p["roomId"])))
                    else None
                ),
            )
            for p in proposal
        ],
        unplaced=[
            schemas.UnplacedLesson(
                offering_id=uuid.UUID(u["offeringId"]),
                course_name=course(uuid.UUID(u["offeringId"])),
                class_groups=loaded.classes.get(uuid.UUID(u["offeringId"]), []),
                length=u["length"],
                reason=u["reason"],
                message=(
                    f"{_lesson(u['length'])} of {described(uuid.UUID(u['offeringId']))} could not be placed: "
                    f"{UNPLACED.get(u['reason'], u['reason'].lower())}."
                ),
            )
            for u in unplaced
        ],
        warnings=[warning(w) for w in warnings],
        metrics=(
            schemas.RunMetrics(
                lessons=metrics["lessons"], placed=metrics["placed"], penalty=metrics["penalty"],
                attempts=metrics["attempts"], duration_ms=metrics["durationMs"],
            )
            if "lessons" in metrics else None
        ),
        replaces=int(metrics.get("replaces", 0)),
        requested_by_name=_person(requester),
        created_at=run.created_at,
        finished_at=run.finished_at,
        applied_at=run.applied_at,
        applies_from=run.applies_from,
        error=run.error,
    )


async def get(session: AsyncSession, scope: AccessScope, run_id: uuid.UUID) -> schemas.RunOut:
    _require_any(scope, "see timetable runs")
    run = await _run_for(session, run_id)
    if run.status in (GenerationStatus.QUEUED, GenerationStatus.RUNNING):
        await _expire_stale(session, run.timetable_id)
        await session.refresh(run)
    return await _view(session, run)


async def list_runs(session: AsyncSession, scope: AccessScope, timetable_id: uuid.UUID) -> list[schemas.RunSummary]:
    _require_any(scope, "see timetable runs")
    await _timetable_for(session, timetable_id)
    rows = (
        await session.execute(
            select(TimetableGenerationRun, User.first_name, User.last_name)
            .join(User, User.id == TimetableGenerationRun.requested_by)
            .where(TimetableGenerationRun.timetable_id == timetable_id)
            .order_by(TimetableGenerationRun.created_at.desc())
            .limit(50)
        )
    ).all()
    return [
        schemas.RunSummary(
            id=r.id, scope=str(r.scope), status=str(r.status), created_at=r.created_at, requested_by_name=f"{first} {last}",
            placed=(r.metrics or {}).get("placed"), lessons=(r.metrics or {}).get("lessons"),
        )
        for r, first, last in rows
    ]


# ── Applying, or not ────────────────────────────────────────────────────────

NOT_READY = {
    GenerationStatus.QUEUED: "It is still being made. Wait for it to finish.",
    GenerationStatus.RUNNING: "It is still being made. Wait for it to finish.",
    GenerationStatus.FAILED: "It did not finish, so there is nothing to apply. Generate again.",
    GenerationStatus.DISCARDED: "It was discarded. Generate again.",
    GenerationStatus.APPLIED: "It has already been applied.",
}


async def apply(
    session: AsyncSession, scope: AccessScope, run_id: uuid.UUID, body: schemas.ApplyRun, by: uuid.UUID
) -> schemas.AppliedOut:
    _require_any(scope, "apply a generated timetable")
    # Locked, so two applying at once are one after the other: the second
    # then finds it applied.
    run = await _run_for(session, run_id, lock=True)
    metrics = run.metrics or {}
    if run.status == GenerationStatus.APPLIED:
        placed = await session.scalar(select(func.count()).where(TimetableEntry.generation_run_id == run.id))
        return schemas.AppliedOut(placed=int(placed or 0), replaced=int(metrics.get("replaces", 0)), applies_from=run.applies_from)
    if run.status not in (GenerationStatus.SUCCEEDED, GenerationStatus.PARTIAL):
        raise ProblemError("STATE_INVALID", NOT_READY[run.status])
    timetable = await _timetable_for(session, run.timetable_id)
    period = await session.get(AcademicPeriod, timetable.academic_period_id)
    assert period is not None

    today = _today()
    starts = body.applies_from or today
    if starts < today:
        raise ProblemError("UNPROCESSABLE", "Lessons already taught stay as they were. Apply it from today or later.")
    if starts > period.end_date:
        raise ProblemError("UNPROCESSABLE", f"The term ends on {period.end_date:%d %B %Y}. Apply it from a day before then.")
    whole_term = starts <= period.start_date

    offerings = {uuid.UUID(o) for o in metrics.get("offerings", [])}
    live = [e for e in await _live_entries(session, timetable.id) if e.course_offering_id in offerings]
    if _basis(live) != metrics.get("basis", []):
        raise ProblemError(
            "STATE_INVALID",
            "The lessons this would replace have been changed, pinned or unpinned since it was made. Generate again.",
        )

    # What the database cannot check for itself, as it is now: a teacher who
    # has since become unavailable, a room since taken out of use.
    proposal = run.proposal or []
    loaded = await _load_offerings(session, {uuid.UUID(p["offeringId"]) for p in proposal})
    teachers = {t.id: t.name for ts in loaded.teachers.values() for t in ts}
    if teachers:
        blocked = (
            await session.scalars(
                select(TeacherUnavailability).where(
                    TeacherUnavailability.teacher_user_id.in_(teachers),
                    TeacherUnavailability.kind == AvailabilityKind.UNAVAILABLE,
                    TeacherUnavailability.academic_period_id.is_(None) | (TeacherUnavailability.academic_period_id == period.id),
                )
            )
        ).all()
        for p in proposal:
            oid = uuid.UUID(p["offeringId"])
            start, end = dt.time.fromisoformat(p["startTime"]), dt.time.fromisoformat(p["endTime"])
            mine = {t.id for t in loaded.teachers.get(oid, [])}
            for u in blocked:
                if u.teacher_user_id in mine and u.day_of_week == p["dayOfWeek"] and u.start_time < end and u.end_time > start:
                    raise ProblemError(
                        "SCHEDULING_CONFLICT",
                        f"{teachers[u.teacher_user_id]} can no longer teach on {DAYS[u.day_of_week]} at {_hhmm(start)}, "
                        "where this puts a lesson. Generate again.",
                    )
    room_ids = {uuid.UUID(p["roomId"]) for p in proposal if p.get("roomId")}
    if room_ids:
        usable = set((await session.scalars(select(Room.id).where(Room.id.in_(room_ids), Room.is_active.is_(True)))).all())
        if room_ids - usable:
            raise ProblemError("SCHEDULING_CONFLICT", "A room this uses has been taken out of use since. Generate again.")

    replaced = [e for e in live if not e.is_locked]
    for e in replaced:
        if whole_term or (e.valid_from is not None and e.valid_from >= starts):
            await session.delete(e)
        else:
            e.valid_to = starts - dt.timedelta(days=1)
            e.updated_by = by
            e.version += 1
    try:
        # The old lessons off first, so the new ones are checked against what stays.
        await session.flush()
        for p in proposal:
            session.add(
                TimetableEntry(
                    timetable_id=timetable.id,
                    course_offering_id=uuid.UUID(p["offeringId"]),
                    day_of_week=p["dayOfWeek"],
                    start_time=dt.time.fromisoformat(p["startTime"]),
                    end_time=dt.time.fromisoformat(p["endTime"]),
                    bell_slot_id=uuid.UUID(p["startSlotId"]),
                    room_id=uuid.UUID(p["roomId"]) if p.get("roomId") else None,
                    valid_from=None if whole_term else starts,
                    is_locked=False,
                    source=EntrySource.GENERATED,
                    generation_run_id=run.id,
                    created_by=by,
                    version=1,
                )
            )
        timetable.has_unpublished_changes = True
        run.status = GenerationStatus.APPLIED
        run.applied_at = _now()
        run.applied_by = by
        run.applies_from = None if whole_term else starts
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if _exclusion(error):
            raise ProblemError(
                "SCHEDULING_CONFLICT",
                "Since this was made, something else has been put where one of its lessons goes. Generate again.",
            ) from error
        raise
    return schemas.AppliedOut(placed=len(proposal), replaced=len(replaced), applies_from=None if whole_term else starts)


async def discard(session: AsyncSession, scope: AccessScope, run_id: uuid.UUID) -> schemas.RunOut:
    _require_any(scope, "discard a timetable run")
    run = await _run_for(session, run_id, lock=True)
    if run.status == GenerationStatus.DISCARDED:
        return await _view(session, run)
    if run.status not in (GenerationStatus.SUCCEEDED, GenerationStatus.PARTIAL):
        raise ProblemError("STATE_INVALID", NOT_READY[run.status])
    run.status = GenerationStatus.DISCARDED
    await session.flush()
    return await _view(session, run)
