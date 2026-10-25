"""Members of staff — 02-api-surface.md §5.

What an administrator picks from when giving someone a class or a subject.
Contact details are deliberately absent: a personal mobile number is never
shown here, and the work contacts belong to the staff profile screens, which
are not built yet.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy import select

from app.auth.dependencies import SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import CamelModel, DataList
from app.models.enums import AccessCondition
from app.models.identity import User
from app.models.people import StaffProfile

router = APIRouter(prefix="/staff", tags=["users"])


class StaffMemberOut(CamelModel):
    user_id: uuid.UUID = Field(alias="userId")
    first_name: str = Field(alias="firstName")
    last_name: str = Field(alias="lastName")
    staff_number: str = Field(alias="staffNumber")
    staff_type: str = Field(alias="staffType")
    job_title: str = Field(alias="jobTitle")
    employment_status: str = Field(alias="employmentStatus")
    primary_level_id: uuid.UUID | None = Field(alias="primaryLevelId")


@router.get("")
async def list_staff(
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("users.read", AccessCondition.ANY_IN_SCOPE))
    ],
    employment_status: Annotated[
        Literal["ACTIVE", "ON_LEAVE", "SUSPENDED", "EXITED"] | None,
        Query(alias="employmentStatus"),
    ] = None,
    staff_type: Annotated[
        Literal["TEACHING", "NON_TEACHING"] | None, Query(alias="staffType")
    ] = None,
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> DataList[StaffMemberOut]:
    stmt = (
        select(StaffProfile, User)
        .join(User, StaffProfile.user_id == User.id)
        .where(User.deleted_at.is_(None))
    )
    if employment_status:
        stmt = stmt.where(StaffProfile.employment_status == employment_status)
    if staff_type:
        stmt = stmt.where(StaffProfile.staff_type == staff_type)
    if level_id:
        stmt = stmt.where(StaffProfile.primary_level_id == level_id)
    rows = await session.execute(
        stmt.order_by(User.last_name, User.first_name, User.id).limit(limit)
    )
    return DataList(
        data=[
            StaffMemberOut(
                user_id=user.id,
                first_name=user.first_name,
                last_name=user.last_name,
                staff_number=profile.staff_number,
                staff_type=str(profile.staff_type),
                job_title=profile.job_title,
                employment_status=str(profile.employment_status),
                primary_level_id=profile.primary_level_id,
            )
            for profile, user in rows.all()
        ]
    )
