"""The signed-in person's own record — 02-api-surface.md §5.

``/me`` is authenticated but permission-free: the caller has already been
established, and there is no permission to check for "read yourself". The
scope is still SELF, so a handler reaching for data is confined to the
caller's own records rather than running unscoped.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth.dependencies import IdentityDep, SessionDep
from app.models.people import Student

router = APIRouter(tags=["me"])


class ActiveRole(BaseModel):
    assignment_id: uuid.UUID = Field(serialization_alias="assignmentId")
    key: str
    name: str
    base_role: str = Field(serialization_alias="baseRole")
    scope_type: str = Field(serialization_alias="scopeType")
    scope_id: uuid.UUID | None = Field(default=None, serialization_alias="scopeId")

    model_config = {"populate_by_name": True}


class MeResponse(BaseModel):
    id: uuid.UUID
    first_name: str = Field(serialization_alias="firstName")
    last_name: str = Field(serialization_alias="lastName")
    display_name: str = Field(serialization_alias="displayName")
    greeting: str
    email: str | None = None
    mobile_e164: str | None = Field(default=None, serialization_alias="mobileE164")
    status: str
    mfa_enabled: bool = Field(serialization_alias="mfaEnabled")
    active_role: ActiveRole = Field(serialization_alias="activeRole")
    student_id: uuid.UUID | None = Field(default=None, serialization_alias="studentId")

    model_config = {"populate_by_name": True}


def _greeting(now: dt.datetime, name: str) -> str:
    """Ghanaian convention: the greeting is part of the address, not decoration.

    Uses the institution's local time rather than the server's, so a school in
    Accra is not told "good evening" because the host runs on UTC.
    """
    hour = now.hour
    if hour < 12:
        part = "morning"
    elif hour < 17:
        part = "afternoon"
    else:
        part = "evening"
    return f"Good {part}, {name}"


@router.get("/me")
async def me(session: SessionDep, identity: IdentityDep) -> MeResponse:
    from zoneinfo import ZoneInfo

    from app.config import get_settings

    user = identity.user
    tz = ZoneInfo(get_settings().institution_timezone)

    # A student's own record id, so the client need not go looking for it to
    # call the SELF-scoped endpoints.
    student_id = await session.scalar(
        select(Student.id).where(Student.user_id == user.id, Student.deleted_at.is_(None))
    )

    return MeResponse(
        id=user.id,
        first_name=user.first_name,
        last_name=user.last_name,
        display_name=user.display_name,
        greeting=_greeting(dt.datetime.now(tz), user.display_name),
        email=user.email,
        mobile_e164=user.mobile_e164,
        status=str(user.status),
        mfa_enabled=user.mfa_enabled,
        active_role=ActiveRole(
            assignment_id=identity.assignment.id,
            key=identity.role.key,
            name=identity.role.name,
            base_role=str(identity.role.base_role),
            scope_type=str(identity.assignment.scope_type),
            scope_id=identity.assignment.scope_id,
        ),
        student_id=student_id,
    )
