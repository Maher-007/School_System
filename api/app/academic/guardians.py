"""A pupil's guardians, and what each may do — schema §5 (student_guardians).

For now this is only what the office needs to run fees: see who is linked to
a pupil, and say which of them may pay online (decision E4: only the ones the
school flags) and which hear about fees. Linking and unlinking parents comes
with the sign-up and approval flow (Addendum 1), once that is agreed.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select

from app.auth.dependencies import SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.common.schemas import DataList
from app.models.enums import AccessCondition
from app.models.identity import User
from app.models.people import Student, StudentGuardian

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(tags=["guardians"])


class GuardianOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    user_id: uuid.UUID = Field(serialization_alias="userId")
    first_name: str = Field(serialization_alias="firstName")
    last_name: str = Field(serialization_alias="lastName")
    mobile_e164: str | None = Field(serialization_alias="mobileE164")
    email: str | None
    relationship: str
    is_primary: bool = Field(serialization_alias="isPrimary")
    status: str
    #: E4: may pay this pupil's fees online.
    can_make_payments: bool = Field(serialization_alias="canMakePayments")
    receives_financial_notifications: bool = Field(serialization_alias="receivesFinancialNotifications")


class UpdateGuardian(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    can_make_payments: bool | None = Field(default=None, alias="canMakePayments")
    receives_financial_notifications: bool | None = Field(default=None, alias="receivesFinancialNotifications")

    @model_validator(mode="after")
    def _something(self) -> "UpdateGuardian":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


def _view(link: StudentGuardian, user: User) -> GuardianOut:
    return GuardianOut(
        id=link.id,
        user_id=user.id,
        first_name=user.first_name,
        last_name=user.last_name,
        mobile_e164=user.mobile_e164,
        email=user.email,
        relationship=str(link.relationship_type),
        is_primary=link.is_primary,
        status=str(link.status),
        can_make_payments=link.can_make_payments,
        receives_financial_notifications=link.receives_financial_notifications,
    )


@router.get("/students/{student_id}/guardians")
async def list_guardians(
    student_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("students.read", ANY))],
) -> DataList[GuardianOut]:
    scope.require(ANY, "see a pupil's guardians")
    student = await session.get(Student, student_id)
    if student is None or student.deleted_at is not None:
        raise ProblemError.not_found("That pupil")
    rows = await session.execute(
        select(StudentGuardian, User)
        .join(User, User.id == StudentGuardian.guardian_user_id)
        .where(StudentGuardian.student_id == student_id)
        .order_by(StudentGuardian.is_primary.desc(), User.last_name, User.first_name)
    )
    return DataList(data=[_view(link, user) for link, user in rows.all()])


@router.patch("/student-guardians/{link_id}")
async def update_guardian(
    link_id: uuid.UUID,
    body: UpdateGuardian,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("guardian_links.approve", ANY))],
) -> GuardianOut:
    """Whether this guardian may pay online, and hears about fees."""
    scope.require(ANY, "change what a guardian may do")
    link = await session.get(StudentGuardian, link_id)
    if link is None:
        raise ProblemError.not_found("That guardian")
    for name in body.model_fields_set:
        setattr(link, name, getattr(body, name))
    await session.flush()
    user = await session.get(User, link.guardian_user_id)
    assert user is not None
    return _view(link, user)
