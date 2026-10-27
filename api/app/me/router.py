"""The signed-in person's own record — 02-api-surface.md §5.

``/me`` is authenticated but permission-free: the caller has already been
established, and there is no permission to check for "read yourself". The
scope is still SELF, so a handler reaching for data is confined to the
caller's own records rather than running unscoped.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common import refs
from app.common.schemas import DataList
from app.config import get_settings
from app.models.academic import AcademicPeriod, Course, CourseEnrollment, CourseOffering, Level
from app.models.enums import AccessCondition, CourseEnrollmentStatus, GuardianLinkStatus
from app.models.identity import Permission, RolePermission, User
from app.models.people import Student, StudentGuardian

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
    #: The active role needs two-factor sign-in (admins and superadmins).
    mfa_required: bool = Field(serialization_alias="mfaRequired")
    #: Without two-factor, the role works until then. Null once it is set up.
    mfa_grace_until: dt.datetime | None = Field(default=None, serialization_alias="mfaGraceUntil")
    active_role: ActiveRole = Field(serialization_alias="activeRole")
    #: The permission codes the active role holds, so the app offers what the
    #: role can do. The API checks every request regardless.
    permissions: list[str]
    #: A pupil's own reference; null for everyone else. Never the internal
    #: id (decision E1).
    student_ref: str | None = Field(default=None, serialization_alias="studentRef")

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
        mfa_required=identity.role.requires_mfa,
        mfa_grace_until=None if user.mfa_enabled else user.mfa_grace_until,
        active_role=ActiveRole(
            assignment_id=identity.assignment.id,
            key=identity.role.key,
            name=identity.role.name,
            base_role=str(identity.role.base_role),
            scope_type=str(identity.assignment.scope_type),
            scope_id=identity.assignment.scope_id,
        ),
        student_ref=refs.encode("stu", student_id) if student_id else None,
        permissions=sorted(
            (
                await session.scalars(
                    select(Permission.code)
                    .join(RolePermission, RolePermission.permission_id == Permission.id)
                    .where(RolePermission.role_id == identity.assignment.role_id)
                )
            ).all()
        ),
    )


class LevelRef(BaseModel):
    code: str
    name: str


class ChildOut(BaseModel):
    model_config = {"populate_by_name": True}

    #: The child's reference, as the per-child routes (report cards) take it.
    #: Never the internal id (decision E1).
    ref: str
    first_name: str = Field(serialization_alias="firstName")
    last_name: str = Field(serialization_alias="lastName")
    display_name: str = Field(serialization_alias="displayName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    status: str
    boarding_status: str = Field(serialization_alias="boardingStatus")
    level: LevelRef
    #: This parent may pay the child's fees online: the school flagged them
    #: (decision E4) and online payment is set up.
    can_pay_online: bool = Field(serialization_alias="canPayOnline")


@router.get("/me/children")
async def my_children(
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("students.read", AccessCondition.LINKED_CHILD))
    ],
) -> DataList[ChildOut]:
    """A parent's linked children, resolved from ACTIVE links on this request.

    Revoking a link removes the child from this list on the next request,
    with the same token. No linked children is an empty list, never everyone.
    """
    scope.require(AccessCondition.LINKED_CHILD, "view linked children")
    if not scope.linked_student_ids:
        return DataList(data=[])

    rows = await session.execute(
        select(Student, User, Level)
        .join(User, Student.user_id == User.id)
        .join(Level, Student.current_level_id == Level.id)
        .where(Student.id.in_(scope.linked_student_ids), Student.deleted_at.is_(None))
        .order_by(Student.admission_number)
    )
    online = bool(get_settings().paystack_secret_key)
    payers = set(
        (
            await session.scalars(
                select(StudentGuardian.student_id).where(
                    StudentGuardian.guardian_user_id == scope.user_id,
                    StudentGuardian.student_id.in_(scope.linked_student_ids),
                    StudentGuardian.status == GuardianLinkStatus.ACTIVE,
                    StudentGuardian.can_make_payments.is_(True),
                )
            )
        ).all()
    )
    return DataList(
        data=[
            ChildOut(
                ref=refs.encode("stu", student.id),
                first_name=user.first_name,
                last_name=user.last_name,
                display_name=user.display_name,
                admission_number=student.admission_number,
                status=str(student.status),
                boarding_status=str(student.boarding_status),
                level=LevelRef(code=level.code, name=level.name),
                can_pay_online=online and student.id in payers,
            )
            for student, user, level in rows.all()
        ]
    )


class TeachingOut(BaseModel):
    """One subject the caller teaches this term, with what a dashboard shows."""

    model_config = {"populate_by_name": True}

    offering_id: uuid.UUID = Field(serialization_alias="offeringId")
    course_id: uuid.UUID = Field(serialization_alias="courseId")
    course_code: str = Field(serialization_alias="courseCode")
    course_name: str = Field(serialization_alias="courseName")
    section_code: str = Field(serialization_alias="sectionCode")
    academic_period_id: uuid.UUID = Field(serialization_alias="academicPeriodId")
    period_name: str = Field(serialization_alias="periodName")
    period_type: str = Field(serialization_alias="periodType")
    level_name: str = Field(serialization_alias="levelName")
    enrolled: int
    #: False until an administrator attaches a marking scheme and scale.
    can_enter_marks: bool = Field(serialization_alias="canEnterMarks")


@router.get("/me/teaching")
async def my_teaching(
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("marks.read", AccessCondition.ASSIGNED))
    ],
) -> DataList[TeachingOut]:
    """The subjects a teacher teaches, from LIVE assignments on this request.

    The teacher's dashboard and the marks screen start here. Ending an
    assignment removes the subject on the next request, as everywhere else.
    """
    scope.require(AccessCondition.ASSIGNED, "list your subjects")
    if not scope.assigned_offering_ids:
        return DataList(data=[])

    enrolled = (
        select(func.count())
        .select_from(CourseEnrollment)
        .where(
            CourseEnrollment.course_offering_id == CourseOffering.id,
            CourseEnrollment.status.in_(
                (CourseEnrollmentStatus.REGISTERED, CourseEnrollmentStatus.COMPLETED)
            ),
        )
        .scalar_subquery()
    )
    rows = await session.execute(
        select(CourseOffering, Course, AcademicPeriod, Level, enrolled)
        .join(Course, Course.id == CourseOffering.course_id)
        .join(AcademicPeriod, AcademicPeriod.id == CourseOffering.academic_period_id)
        .join(Level, Level.id == CourseOffering.level_id)
        .where(CourseOffering.id.in_(scope.assigned_offering_ids))
        .order_by(AcademicPeriod.start_date.desc(), Course.code)
    )
    return DataList(
        data=[
            TeachingOut(
                offering_id=offering.id,
                course_id=course.id,
                course_code=course.code,
                course_name=course.name,
                section_code=offering.section_code,
                academic_period_id=period.id,
                period_name=period.name,
                period_type=str(period.period_type),
                level_name=level.name,
                enrolled=count,
                can_enter_marks=bool(offering.assessment_scheme_id and offering.grading_scale_id),
            )
            for offering, course, period, level, count in rows.all()
        ]
    )
