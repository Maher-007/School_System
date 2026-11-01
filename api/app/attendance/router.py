"""Taking the register — 02-api-surface.md §11.

Every route here is ASSIGNED, which only a TEACHER holds. Taking attendance is
the teacher's job, and the scope confines it to the classes they actually
teach. An administrator corrects a register through a different permission.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.attendance import schemas, service
from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import DataList
from app.models.enums import AccessCondition

ASSIGNED = AccessCondition.ASSIGNED

router = APIRouter(prefix="/class-sessions", tags=["attendance"])

RecordScope = Annotated[
    AccessScope, Depends(require_permission("student_attendance.record", ASSIGNED))
]


@router.get("")
async def list_sessions(
    session: SessionDep,
    scope: RecordScope,
    on: Annotated[dt.date | None, Query(alias="date")] = None,
    date_from: Annotated[dt.date | None, Query(alias="from")] = None,
    date_to: Annotated[dt.date | None, Query(alias="to")] = None,
    pending: bool = False,
) -> DataList[schemas.ClassSessionOut]:
    """A teacher's lessons. ``pending=true`` is the "registers still to take" list."""
    rows = await service.list_sessions(
        session, scope, on=on, date_from=date_from, date_to=date_to, pending=pending
    )
    return DataList(data=[schemas.ClassSessionOut.model_validate(r) for r in rows])


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_session(
    body: schemas.CreateSession,
    session: SessionDep,
    scope: RecordScope,
) -> schemas.ClassSessionOut:
    return schemas.ClassSessionOut.model_validate(
        await service.create_session(session, scope, body)
    )


@router.patch("/{session_id}")
async def change_session(
    session_id: uuid.UUID,
    body: schemas.ChangeSession,
    session: SessionDep,
    scope: RecordScope,
) -> schemas.ClassSessionOut:
    """Cancel a lesson that did not happen (with the reason), or put it back."""
    return schemas.ClassSessionOut.model_validate(
        await service.change_session(session, scope, session_id, body)
    )


@router.get("/{session_id}/register")
async def get_register(
    session_id: uuid.UUID,
    session: SessionDep,
    scope: RecordScope,
) -> schemas.RegisterOut:
    lesson, entries = await service.get_register(session, scope, session_id)
    return schemas.RegisterOut(
        session=schemas.ClassSessionOut.model_validate(lesson),
        entries=[schemas.RegisterEntryOut.model_validate(e) for e in entries],
    )


@router.put("/{session_id}/register")
async def submit_register(
    session_id: uuid.UUID,
    body: schemas.SubmitRegister,
    session: SessionDep,
    identity: IdentityDep,
    scope: RecordScope,
) -> schemas.RegisterRecordedOut:
    recorded = await service.submit_register(session, scope, session_id, body, identity.user_id)
    return schemas.RegisterRecordedOut(recorded=recorded)
