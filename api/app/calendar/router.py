"""The academic calendar — 02-api-surface.md §9.

Everyone reads it (``calendar.read``); administrators manage events
(``calendar.manage``); public holidays are the superadmin's, after a fresh
step-up (``holidays.manage``), because every timetable and register in the
school follows them.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy import select

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.calendar import schemas, service
from app.common.schemas import DataList
from app.models.enums import AccessCondition
from app.models.identity import Permission, RolePermission

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(prefix="/calendar", tags=["calendar"])

ReadScope = Annotated[AccessScope, Depends(require_permission("calendar.read", ANY))]
ManageScope = Annotated[AccessScope, Depends(require_permission("calendar.manage", ANY))]
HolidaysScope = Annotated[AccessScope, Depends(require_permission("holidays.manage", ANY))]

From = Annotated[dt.date, Query(alias="from")]
To = Annotated[dt.date, Query(alias="to")]
LevelId = Annotated[uuid.UUID | None, Query(alias="levelId")]
Year = Annotated[int, Query(ge=service.FIRST_YEAR, le=service.LAST_YEAR)]


async def _may_manage(session: SessionDep, identity: IdentityDep) -> bool:
    return (
        await session.scalar(
            select(RolePermission.role_id)
            .join(Permission, RolePermission.permission_id == Permission.id)
            .where(RolePermission.role_id == identity.assignment.role_id, Permission.code == "calendar.manage")
        )
    ) is not None


# ── Events ──────────────────────────────────────────────────────────────────


@router.get("/event-types")
async def event_types(session: SessionDep, scope: ReadScope) -> DataList[schemas.EventTypeOut]:
    return DataList(data=await service.event_types(session))


@router.get("/events")
async def list_events(
    session: SessionDep,
    identity: IdentityDep,
    scope: ReadScope,
    date_from: From,
    date_to: To,
    level_id: LevelId = None,
    include_drafts: Annotated[bool, Query(alias="includeDrafts")] = False,
) -> DataList[schemas.EventOut]:
    """Events in the range. ``includeDrafts`` adds drafts, for those who
    manage the calendar; for anyone else it is ignored."""
    unpublished = include_drafts and await _may_manage(session, identity)
    return DataList(
        data=await service.list_events(session, scope, date_from, date_to, level_id=level_id, unpublished=unpublished)
    )


@router.post("/events", status_code=status.HTTP_201_CREATED)
async def create_event(
    body: schemas.EventIn, session: SessionDep, identity: IdentityDep, scope: ManageScope
) -> schemas.EventOut:
    """A new event, as a draft: nobody sees it until it is published."""
    return await service.create_event(session, body, identity.user_id)


@router.patch("/events/{event_id}")
async def change_event(
    event_id: uuid.UUID, body: schemas.EventChange, session: SessionDep, identity: IdentityDep, scope: ManageScope
) -> schemas.EventOut:
    return await service.change_event(session, event_id, body, identity.user_id)


@router.post("/events/{event_id}/publish")
async def publish_event(
    event_id: uuid.UUID, session: SessionDep, identity: IdentityDep, scope: ManageScope
) -> schemas.EventOut:
    return await service.publish_event(session, event_id, identity.user_id)


@router.post("/events/{event_id}/cancel")
async def cancel_event(
    event_id: uuid.UUID, session: SessionDep, identity: IdentityDep, scope: ManageScope
) -> schemas.EventOut:
    """A published event called off. It stays on the calendar, marked cancelled."""
    return await service.cancel_event(session, event_id, identity.user_id)


@router.delete("/events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_event(event_id: uuid.UUID, session: SessionDep, scope: ManageScope) -> Response:
    """A draft only: a published event is cancelled instead."""
    await service.delete_event(session, event_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ── Public holidays ─────────────────────────────────────────────────────────


@router.get("/holidays")
async def holidays(session: SessionDep, scope: ReadScope, year: Year) -> schemas.HolidayYearOut:
    """The year's public holidays, worked out from the rules the first time
    a year is asked for, and the announced ones still to be entered."""
    return await service.holiday_year(session, year)


@router.post("/holidays/recompute")
async def recompute(session: SessionDep, scope: HolidaysScope, year: Year) -> schemas.HolidayYearOut:
    """Works the year out again. Dates someone confirmed or changed stay."""
    return await service.recompute(session, year)


@router.post("/holidays", status_code=status.HTTP_201_CREATED)
async def declare(
    body: schemas.DeclareHoliday, session: SessionDep, identity: IdentityDep, scope: HolidaysScope
) -> schemas.HolidayOut:
    return await service.declare(session, body, identity.user_id)


@router.patch("/holidays/{holiday_id}")
async def change_holiday(
    holiday_id: uuid.UUID, body: schemas.HolidayChange, session: SessionDep, identity: IdentityDep, scope: HolidaysScope
) -> schemas.HolidayOut:
    return await service.change_holiday(session, holiday_id, body, identity.user_id)


@router.post("/holidays/{holiday_id}/confirm")
async def confirm(
    holiday_id: uuid.UUID, body: schemas.ConfirmHoliday, session: SessionDep, identity: IdentityDep, scope: HolidaysScope
) -> schemas.HolidayOut:
    return await service.confirm(session, holiday_id, body, identity.user_id)


@router.delete("/holidays/{holiday_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_holiday(holiday_id: uuid.UUID, session: SessionDep, scope: HolidaysScope) -> Response:
    """Off the calendar. A rule's holiday stays off when the year is worked out again."""
    await service.remove_holiday(session, holiday_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/holiday-rules")
async def holiday_rules(session: SessionDep, scope: HolidaysScope) -> DataList[schemas.HolidayRuleOut]:
    return DataList(data=await service.holiday_rules(session))


# ── The days with no lessons ────────────────────────────────────────────────


@router.get("/non-instructional-days")
async def non_instructional_days(
    session: SessionDep, scope: ReadScope, date_from: From, date_to: To, level_id: LevelId = None
) -> DataList[schemas.NonInstructionalDay]:
    """The one list the timetable, registers and exams follow."""
    return DataList(data=await service.non_instructional_days(session, date_from, date_to, level_id))
