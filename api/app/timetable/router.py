"""The class timetable — 02-api-surface.md §12, stage T1.

Placing, moving and swapping lessons are checked first and refused with the
list of clashes (409, §4.4); ``.../entries/validate`` is the same check with
nothing written, for a screen to ask "can it go here?". Teachers, pupils and
parents read the PUBLISHED timetable only; administrators work on the draft.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response, status

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.common.schemas import DataList
from app.models.enums import AccessCondition
from app.timetable import schemas, service

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(tags=["timetable"])

ReadScope = Annotated[AccessScope, Depends(require_permission("timetable.read", ANY))]
EditScope = Annotated[AccessScope, Depends(require_permission("timetable.edit", ANY))]


# ── Rooms ───────────────────────────────────────────────────────────────────


@router.get("/rooms")
async def list_rooms(
    session: SessionDep,
    scope: ReadScope,
    include_inactive: Annotated[bool, Query(alias="includeInactive")] = False,
) -> DataList[schemas.RoomOut]:
    return DataList(data=await service.list_rooms(session, scope, include_inactive=include_inactive))


@router.post("/rooms", status_code=status.HTTP_201_CREATED)
async def create_room(
    body: schemas.CreateRoom,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("rooms.manage", ANY))],
) -> schemas.RoomOut:
    return await service.create_room(session, scope, body)


@router.patch("/rooms/{room_id}")
async def update_room(
    room_id: uuid.UUID,
    body: schemas.UpdateRoom,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("rooms.manage", ANY))],
) -> schemas.RoomOut:
    return await service.update_room(session, scope, room_id, body)


# ── Bell schedules ──────────────────────────────────────────────────────────


@router.get("/bell-schedules")
async def list_bell_schedules(
    session: SessionDep,
    scope: ReadScope,
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
) -> DataList[schemas.BellScheduleOut]:
    return DataList(data=await service.list_bell_schedules(session, scope, level_id=level_id))


@router.post("/bell-schedules", status_code=status.HTTP_201_CREATED)
async def create_bell_schedule(body: schemas.CreateBellSchedule, session: SessionDep, scope: EditScope) -> schemas.BellScheduleOut:
    """Overlapping slots on one day are refused (exclusion constraint)."""
    return await service.create_bell_schedule(session, scope, body)


@router.patch("/bell-schedules/{schedule_id}")
async def update_bell_schedule(
    schedule_id: uuid.UUID, body: schemas.UpdateBellSchedule, session: SessionDep, scope: EditScope
) -> schemas.BellScheduleOut:
    return await service.update_bell_schedule(session, scope, schedule_id, body)


# ── A subject, for the timetable ────────────────────────────────────────────


@router.get("/course-offerings/{offering_id}/timetabling")
async def get_offering_timetabling(
    offering_id: uuid.UUID, session: SessionDep, scope: ReadScope
) -> schemas.OfferingTimetablingOut:
    return await service.get_offering_timetabling(session, scope, offering_id)


@router.patch("/course-offerings/{offering_id}/timetabling")
async def set_offering_timetabling(
    offering_id: uuid.UUID,
    body: schemas.OfferingTimetabling,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("offerings.manage", ANY))],
) -> schemas.OfferingTimetablingOut:
    """Lessons a week, double periods, the room it needs, its classes, its option block."""
    return await service.set_offering_timetabling(session, scope, offering_id, body)


# ── Teachers' own constraints ───────────────────────────────────────────────

OwnAvailability = Annotated[AccessScope, Depends(require_permission("teacher_availability.manage", AccessCondition.SELF))]


@router.get("/me/unavailability")
async def my_unavailability(session: SessionDep, identity: IdentityDep, scope: OwnAvailability) -> DataList[schemas.UnavailabilityOut]:
    return DataList(data=await service.list_unavailability(session, identity.user_id))


@router.put("/me/unavailability")
async def replace_my_unavailability(
    body: schemas.ReplaceUnavailability, session: SessionDep, identity: IdentityDep, scope: OwnAvailability
) -> DataList[schemas.UnavailabilityOut]:
    """The whole list again: times this teacher cannot teach, or would rather not."""
    return DataList(data=await service.replace_unavailability(session, identity.user_id, body))


@router.get("/staff/{user_id}/unavailability")
async def staff_unavailability(user_id: uuid.UUID, session: SessionDep, scope: EditScope) -> DataList[schemas.UnavailabilityOut]:
    return DataList(data=await service.list_unavailability(session, user_id))


# ── Own timetables (published only) ─────────────────────────────────────────


@router.get("/timetables/me")
async def my_timetable(
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("timetable.read", AccessCondition.SELF))],
) -> schemas.OwnTimetableOut:
    """A teacher's lessons, or a pupil's, as published."""
    return await service.own(session, identity.user_id, str(identity.base_role))


@router.get("/timetables/me/children/{student_ref}")
async def child_timetable(
    student_ref: Annotated[str, Path(min_length=4, max_length=64)],
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("timetable.read", AccessCondition.LINKED_CHILD))],
) -> schemas.OwnTimetableOut:
    student_id = refs.decode("stu", student_ref)
    if student_id is None or student_id not in scope.linked_student_ids:
        raise ProblemError.not_found("That pupil")
    return await service.for_pupil(session, student_id)


# ── The working timetable ───────────────────────────────────────────────────


@router.post("/timetables", status_code=status.HTTP_201_CREATED)
async def start_timetable(body: schemas.StartTimetable, session: SessionDep, scope: EditScope) -> schemas.TimetableOut:
    """One per term, on the level's bell schedule."""
    return await service.start(session, scope, body)


@router.get("/timetables/{academic_period_id}")
async def get_timetable(academic_period_id: uuid.UUID, session: SessionDep, scope: ReadScope) -> schemas.TimetableOut:
    """The working timetable: every lesson placed, and every subject still to place."""
    return await service.view(session, scope, academic_period_id)


@router.post("/timetables/{timetable_id}/entries/validate")
async def validate_entry(
    timetable_id: uuid.UUID, body: schemas.PlaceEntry, session: SessionDep, scope: EditScope
) -> schemas.ValidationOut:
    """Would it fit? Writes nothing."""
    return await service.validate(session, scope, timetable_id, body)


@router.post("/timetables/{timetable_id}/entries", status_code=status.HTTP_201_CREATED)
async def place_entry(
    timetable_id: uuid.UUID, body: schemas.PlaceEntry, session: SessionDep, identity: IdentityDep, scope: EditScope
) -> schemas.PlacedOut:
    """201 with any warnings, or 409 SCHEDULING_CONFLICT with the clashes."""
    return await service.place(session, scope, timetable_id, body, identity.user_id)


@router.patch("/timetables/{timetable_id}/entries:swap")
async def swap_entries(
    timetable_id: uuid.UUID, body: schemas.SwapEntries, session: SessionDep, identity: IdentityDep, scope: EditScope
) -> DataList[schemas.EntryOut]:
    return DataList(data=await service.swap(session, scope, timetable_id, body, identity.user_id))


@router.patch("/timetables/{timetable_id}/entries/{entry_id}")
async def move_entry(
    timetable_id: uuid.UUID, entry_id: uuid.UUID, body: schemas.MoveEntry, session: SessionDep, identity: IdentityDep, scope: EditScope
) -> schemas.PlacedOut:
    return await service.move(session, scope, timetable_id, entry_id, body, identity.user_id)


@router.delete("/timetables/{timetable_id}/entries/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_entry(timetable_id: uuid.UUID, entry_id: uuid.UUID, session: SessionDep, scope: EditScope) -> Response:
    await service.remove(session, scope, timetable_id, entry_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/timetables/{timetable_id}/entries/{entry_id}/lock")
async def lock_entry(
    timetable_id: uuid.UUID, entry_id: uuid.UUID, body: schemas.LockEntry, session: SessionDep, scope: EditScope
) -> schemas.EntryOut:
    """A pinned lesson is never moved by regeneration, nor removed by accident."""
    return await service.lock(session, scope, timetable_id, entry_id, body.locked)


@router.post("/timetables/{timetable_id}/publish")
async def publish(
    timetable_id: uuid.UUID,
    body: schemas.Publish,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("timetable.publish", ANY))],
) -> schemas.VersionOut:
    """Snapshots a version: what teachers, pupils and parents then see."""
    return await service.publish(session, scope, timetable_id, body, identity.user_id)


@router.get("/timetables/{timetable_id}/versions")
async def versions(timetable_id: uuid.UUID, session: SessionDep, scope: ReadScope) -> DataList[schemas.VersionOut]:
    return DataList(data=await service.versions(session, scope, timetable_id))
