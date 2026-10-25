"""The rest of the academic structure: what is current, moving a term on,
one course in detail, year groups and class groups.

Ported from the NestJS academic-years, academic-periods, courses and
class-groups repositories.

LEVEL SCOPE. An administrator's role may be scoped to the whole institution
or to one level. These functions check the level a row belongs to against
that scope. Reads of something out of reach answer NOT_FOUND, so the reply
does not confirm it exists; writes to a level out of reach answer
PERMISSION_DENIED, because the caller has already named a level they can see.
"""

from __future__ import annotations

import datetime as dt
import uuid
from zoneinfo import ZoneInfo

from sqlalchemy import select, update
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.academic import schemas
from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.config import get_settings
from app.models.academic import (
    AcademicPeriod,
    AcademicYear,
    ClassGroup,
    Course,
    Level,
    YearGroup,
)
from app.models.enums import (
    AcademicYearStatus,
    PeriodStatus,
    PeriodType,
    RoomType,
    ScopeType,
)
from app.models.people import StaffProfile

#: Forward only, with one step back to let a late mark in.
ALLOWED_TRANSITIONS: dict[PeriodStatus, set[PeriodStatus]] = {
    PeriodStatus.PLANNED: {PeriodStatus.OPEN},
    PeriodStatus.OPEN: {PeriodStatus.MARKS_ENTRY_CLOSED},
    PeriodStatus.MARKS_ENTRY_CLOSED: {PeriodStatus.CLOSED, PeriodStatus.OPEN},
    PeriodStatus.CLOSED: set(),
}


def _can_reach_level(scope: AccessScope, level_id: uuid.UUID) -> bool:
    if scope.scope_type is ScopeType.INSTITUTION:
        return True
    return scope.scope_type is ScopeType.LEVEL and scope.scope_id == level_id


def _require_level(scope: AccessScope, level_id: uuid.UUID) -> None:
    if not _can_reach_level(scope, level_id):
        raise ProblemError(
            "PERMISSION_DENIED",
            "That level is outside the part of the institution you administer.",
        )


def _require_institution(scope: AccessScope) -> None:
    if scope.scope_type is not ScopeType.INSTITUTION:
        raise ProblemError(
            "PERMISSION_DENIED",
            "Only an institution-wide administrator can change the current academic year.",
        )


def _today() -> dt.date:
    """Today where the school is, not where the server is."""
    return dt.datetime.now(ZoneInfo(get_settings().institution_timezone)).date()


# ── What is current ─────────────────────────────────────────────────────────


async def current_year(session: AsyncSession, scope: AccessScope) -> AcademicYear:
    year = await session.scalar(select(AcademicYear).where(AcademicYear.is_current.is_(True)))
    if year is None:
        # A setup state, not a lookup failure, and the reader can fix it.
        raise ProblemError(
            "NOT_FOUND",
            "No academic year has been set as current yet. An administrator needs to set one.",
        )
    return year


async def set_current_year(
    session: AsyncSession, scope: AccessScope, year_id: uuid.UUID
) -> AcademicYear:
    """Exactly one year is current, so setting one unsets the others.

    A partial unique index allows only one current year; the old one is
    cleared and flushed first so the index never sees two.
    """
    _require_institution(scope)
    year = await session.get(AcademicYear, year_id)
    if year is None:
        raise ProblemError.not_found("That academic year")
    if year.status == AcademicYearStatus.CLOSED:
        raise ProblemError(
            "STATE_INVALID",
            "That academic year is closed. Reopen it before making it the current year.",
        )

    await session.execute(
        update(AcademicYear)
        .where(AcademicYear.is_current.is_(True), AcademicYear.id != year.id)
        .values(is_current=False)
        .execution_options(synchronize_session="fetch")
    )
    await session.flush()
    year.is_current = True
    year.status = AcademicYearStatus.ACTIVE
    await session.flush()
    return year


async def current_period(
    session: AsyncSession, scope: AccessScope, level_id: uuid.UUID
) -> AcademicPeriod:
    """The term or semester covering today, for one level."""
    if not _can_reach_level(scope, level_id):
        raise ProblemError.not_found("That level")
    today = _today()
    period = await session.scalar(
        select(AcademicPeriod)
        .where(
            AcademicPeriod.level_id == level_id,
            AcademicPeriod.start_date <= today,
            AcademicPeriod.end_date >= today,
        )
        .order_by(AcademicPeriod.start_date.desc())
        .limit(1)
    )
    if period is None:
        raise ProblemError(
            "NOT_FOUND",
            "No term or semester covers today for that level. It may be a vacation, or the "
            "terms may not be set up yet.",
        )
    return period


async def change_period_status(
    session: AsyncSession,
    scope: AccessScope,
    period_id: uuid.UUID,
    body: schemas.PeriodStatusChange,
) -> AcademicPeriod:
    period = await session.get(AcademicPeriod, period_id)
    if period is None or not _can_reach_level(scope, period.level_id):
        raise ProblemError.not_found("That term")

    target = PeriodStatus(body.status)
    if target != period.status and target not in ALLOWED_TRANSITIONS[period.status]:
        raise ProblemError(
            "STATE_INVALID",
            f"A term cannot move from {period.status} to {target}.",
        )
    period.status = target
    await session.flush()
    return period


# ── One course ──────────────────────────────────────────────────────────────


async def get_course(session: AsyncSession, scope: AccessScope, course_id: uuid.UUID) -> Course:
    course = await session.get(Course, course_id)
    if course is None or not _can_reach_level(scope, course.level_id):
        raise ProblemError.not_found("That course")
    return course


async def update_course(
    session: AsyncSession, scope: AccessScope, course_id: uuid.UUID, body: schemas.UpdateCourse
) -> Course:
    course = await get_course(session, scope, course_id)

    if body.credit_hours is not None and course.period_type == PeriodType.TERM:
        raise ProblemError(
            "VALIDATION_FAILED",
            "This level runs terms, which do not use credit hours. Set periods per week instead.",
        )

    changes = {
        "name": body.name,
        "short_name": body.short_name,
        "description": body.description,
        "is_core": body.is_core,
        "default_credit_hours": body.credit_hours,
        "default_periods_per_week": body.periods_per_week,
        "default_session_length": body.session_length,
        "required_room_type": RoomType(body.required_room_type) if body.required_room_type else None,
        "is_active": body.is_active,
    }
    for column, value in changes.items():
        if value is not None:
            setattr(course, column, value.strip() if isinstance(value, str) else value)
    await session.flush()
    return course


# ── Year groups ─────────────────────────────────────────────────────────────


async def list_year_groups(
    session: AsyncSession, scope: AccessScope, *, level_id: uuid.UUID | None = None
) -> list[YearGroup]:
    stmt = select(YearGroup)
    # A level-scoped administrator sees their level whatever they ask for.
    if scope.scope_type is ScopeType.LEVEL:
        stmt = stmt.where(YearGroup.level_id == scope.scope_id)
    elif scope.scope_type is not ScopeType.INSTITUTION:
        return []
    elif level_id:
        stmt = stmt.where(YearGroup.level_id == level_id)
    rows = await session.scalars(stmt.order_by(YearGroup.level_id, YearGroup.ordinal))
    return list(rows.all())


async def create_year_group(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateYearGroup
) -> YearGroup:
    if await session.get(Level, body.level_id) is None:
        raise ProblemError.not_found("That level")
    _require_level(scope, body.level_id)

    group = YearGroup(
        level_id=body.level_id, ordinal=body.ordinal, code=body.code, name=body.name
    )
    session.add(group)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if "duplicate key" in str(getattr(error, "orig", error)):
            raise ProblemError(
                "STATE_INVALID", f"That level already has a year {body.ordinal}."
            ) from error
        raise
    return group


# ── Class groups ────────────────────────────────────────────────────────────


async def list_class_groups(
    session: AsyncSession,
    scope: AccessScope,
    *,
    academic_year_id: uuid.UUID | None = None,
    level_id: uuid.UUID | None = None,
    year_group_id: uuid.UUID | None = None,
    class_teacher_user_id: uuid.UUID | None = None,
    limit: int = 100,
) -> list[ClassGroup]:
    stmt = select(ClassGroup)
    # A level-scoped administrator sees their level whatever they ask for.
    if scope.scope_type is ScopeType.LEVEL:
        stmt = stmt.where(ClassGroup.level_id == scope.scope_id)
    elif scope.scope_type is not ScopeType.INSTITUTION:
        return []
    elif level_id:
        stmt = stmt.where(ClassGroup.level_id == level_id)
    if academic_year_id:
        stmt = stmt.where(ClassGroup.academic_year_id == academic_year_id)
    if year_group_id:
        stmt = stmt.where(ClassGroup.year_group_id == year_group_id)
    if class_teacher_user_id:
        stmt = stmt.where(ClassGroup.class_teacher_user_id == class_teacher_user_id)
    rows = await session.scalars(stmt.order_by(ClassGroup.code).limit(limit))
    return list(rows.all())


async def get_class_group(
    session: AsyncSession, scope: AccessScope, class_group_id: uuid.UUID
) -> ClassGroup:
    group = await session.get(ClassGroup, class_group_id)
    if group is None or not _can_reach_level(scope, group.level_id):
        raise ProblemError.not_found("That class")
    return group


async def _assert_is_staff(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Checked here for a readable message, and again by a trigger: the
    class teacher sees the whole class, so it matters who that is."""
    if await session.get(StaffProfile, user_id) is None:
        raise ProblemError(
            "VALIDATION_FAILED", "A class teacher must be a member of staff. That account is not."
        )


def _translate(error: DBAPIError, code: str) -> ProblemError:
    message = str(getattr(error, "orig", error))
    if "duplicate key" in message:
        return ProblemError(
            "STATE_INVALID", f"A class with the code {code} already exists in this academic year."
        )
    if "foreign key" in message:
        return ProblemError(
            "UNPROCESSABLE", "That academic year, year group or programme could not be found."
        )
    if "must be a member of staff" in message:
        return ProblemError("VALIDATION_FAILED", "A class teacher must be a member of staff.")
    if "programme belongs to a different level" in message:
        return ProblemError("VALIDATION_FAILED", "That programme belongs to a different level.")
    raise error


async def create_class_group(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateClassGroup
) -> ClassGroup:
    year_group_level = await session.scalar(
        select(YearGroup.level_id).where(YearGroup.id == body.year_group_id)
    )
    if year_group_level is None:
        raise ProblemError.not_found("That year group")
    # The level comes from the year group, never the caller.
    _require_level(scope, year_group_level)
    if body.class_teacher_user_id:
        await _assert_is_staff(session, body.class_teacher_user_id)

    group = ClassGroup(
        academic_year_id=body.academic_year_id,
        level_id=year_group_level,
        year_group_id=body.year_group_id,
        programme_id=body.programme_id,
        code=body.code,
        name=body.name,
        class_teacher_user_id=body.class_teacher_user_id,
        capacity=body.capacity,
    )
    session.add(group)
    try:
        await session.flush()
    except (IntegrityError, DBAPIError) as error:
        await session.rollback()
        raise _translate(error, body.code) from error
    return group


async def update_class_group(
    session: AsyncSession,
    scope: AccessScope,
    class_group_id: uuid.UUID,
    body: schemas.UpdateClassGroup,
) -> ClassGroup:
    group = await get_class_group(session, scope, class_group_id)
    _require_level(scope, group.level_id)
    if body.class_teacher_user_id:
        await _assert_is_staff(session, body.class_teacher_user_id)

    # Only the fields sent are changed; a field sent as null is cleared.
    for field in body.model_fields_set:
        value = getattr(body, field)
        setattr(group, field, value.strip() if isinstance(value, str) else value)
    try:
        await session.flush()
    except (IntegrityError, DBAPIError) as error:
        await session.rollback()
        raise _translate(error, group.code) from error
    return group
