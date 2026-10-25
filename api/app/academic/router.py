"""Academic and operational routes — 02-api-surface.md §7, §8.

Each route names the permission and the access condition it was written for,
exactly as the Nest decorators did. ``Depends(require_permission(...))`` is
the FastAPI spelling of ``@RequirePermission(...)``, and it returns the
``AccessScope`` the service layer requires — so a route that forgets to
declare one cannot call the service at all.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, status

from app.academic import schemas, service, structure
from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import DataList
from app.models.enums import AccessCondition

ANY = AccessCondition.ANY_IN_SCOPE

router = APIRouter(tags=["academic"])



# ── Levels ──────────────────────────────────────────────────────────────────


@router.get("/levels")
async def list_levels(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
) -> DataList[schemas.LevelOut]:
    rows = await service.list_levels(session, scope)
    return {"data": [schemas.LevelOut.model_validate(r) for r in rows]}


@router.post("/levels", status_code=status.HTTP_201_CREATED)
async def create_level(
    body: schemas.CreateLevel,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.manage", ANY))],
) -> schemas.LevelOut:
    return schemas.LevelOut.model_validate(await service.create_level(session, scope, body))


@router.patch("/levels/{level_id}")
async def update_level(
    level_id: uuid.UUID,
    body: schemas.UpdateLevel,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.manage", ANY))],
) -> schemas.LevelOut:
    return schemas.LevelOut.model_validate(
        await service.update_level(session, scope, level_id, body)
    )


# ── Academic years and terms ────────────────────────────────────────────────


@router.get("/academic-years")
async def list_years(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
) -> DataList[schemas.AcademicYearOut]:
    rows = await service.list_years(session, scope)
    return {"data": [schemas.AcademicYearOut.model_validate(r) for r in rows]}


@router.post("/academic-years", status_code=status.HTTP_201_CREATED)
async def create_year(
    body: schemas.CreateAcademicYear,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_years.manage", ANY))],
) -> schemas.AcademicYearOut:
    return schemas.AcademicYearOut.model_validate(await service.create_year(session, scope, body))


@router.get("/academic-years/current")
async def current_year(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
) -> schemas.AcademicYearOut:
    return schemas.AcademicYearOut.model_validate(await structure.current_year(session, scope))


@router.post("/academic-years/{year_id}/set-current")
async def set_current_year(
    year_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_years.manage", ANY))],
) -> schemas.AcademicYearOut:
    """Makes this the one current year, and unsets whichever was before."""
    return schemas.AcademicYearOut.model_validate(
        await structure.set_current_year(session, scope, year_id)
    )


@router.get("/academic-periods/current")
async def current_period(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
    level_id: Annotated[uuid.UUID, Query(alias="levelId")],
) -> schemas.AcademicPeriodOut:
    """The term or semester covering today, in the institution's timezone."""
    return schemas.AcademicPeriodOut.model_validate(
        await structure.current_period(session, scope, level_id)
    )


@router.post("/academic-periods/{period_id}/status")
async def change_period_status(
    period_id: uuid.UUID,
    body: schemas.PeriodStatusChange,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_years.manage", ANY, narrows_scope=True))],
) -> schemas.AcademicPeriodOut:
    return schemas.AcademicPeriodOut.model_validate(
        await structure.change_period_status(session, scope, period_id, body)
    )


@router.get("/academic-periods")
async def list_periods(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
    academic_year_id: Annotated[uuid.UUID | None, Query(alias="academicYearId")] = None,
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
) -> DataList[schemas.AcademicPeriodOut]:
    rows = await service.list_periods(
        session, scope, academic_year_id=academic_year_id, level_id=level_id
    )
    return {"data": [schemas.AcademicPeriodOut.model_validate(r) for r in rows]}


@router.post("/academic-periods", status_code=status.HTTP_201_CREATED)
async def create_period(
    body: schemas.CreateAcademicPeriod,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_years.manage", ANY))],
) -> schemas.AcademicPeriodOut:
    return schemas.AcademicPeriodOut.model_validate(
        await service.create_period(session, scope, body)
    )


# ── Courses ─────────────────────────────────────────────────────────────────


@router.get("/courses")
async def list_courses(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
) -> DataList[schemas.CourseOut]:
    rows = await service.list_courses(session, scope, level_id=level_id)
    return {"data": [schemas.CourseOut.model_validate(r) for r in rows]}


@router.post("/courses", status_code=status.HTTP_201_CREATED)
async def create_course(
    body: schemas.CreateCourse,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("courses.manage", ANY))],
) -> schemas.CourseOut:
    return schemas.CourseOut.model_validate(await service.create_course(session, scope, body))


@router.get("/courses/{course_id}")
async def get_course(
    course_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
) -> schemas.CourseOut:
    return schemas.CourseOut.model_validate(await structure.get_course(session, scope, course_id))


@router.patch("/courses/{course_id}")
async def update_course(
    course_id: uuid.UUID,
    body: schemas.UpdateCourse,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("courses.manage", ANY, narrows_scope=True))],
) -> schemas.CourseOut:
    return schemas.CourseOut.model_validate(
        await structure.update_course(session, scope, course_id, body)
    )


# ── Year groups ─────────────────────────────────────────────────────────────


@router.get("/year-groups")
async def list_year_groups(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
) -> DataList[schemas.YearGroupOut]:
    rows = await structure.list_year_groups(session, scope, level_id=level_id)
    return DataList(data=[schemas.YearGroupOut.model_validate(r) for r in rows])


@router.post("/year-groups", status_code=status.HTTP_201_CREATED)
async def create_year_group(
    body: schemas.CreateYearGroup,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.manage", ANY, narrows_scope=True))],
) -> schemas.YearGroupOut:
    return schemas.YearGroupOut.model_validate(
        await structure.create_year_group(session, scope, body)
    )


# ── Class groups ────────────────────────────────────────────────────────────


@router.get("/class-groups")
async def list_class_groups(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
    academic_year_id: Annotated[uuid.UUID | None, Query(alias="academicYearId")] = None,
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
    year_group_id: Annotated[uuid.UUID | None, Query(alias="yearGroupId")] = None,
    class_teacher_user_id: Annotated[uuid.UUID | None, Query(alias="classTeacherUserId")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
) -> DataList[schemas.ClassGroupOut]:
    rows = await structure.list_class_groups(
        session,
        scope,
        academic_year_id=academic_year_id,
        level_id=level_id,
        year_group_id=year_group_id,
        class_teacher_user_id=class_teacher_user_id,
        limit=limit,
    )
    return DataList(data=[schemas.ClassGroupOut.model_validate(r) for r in rows])


@router.get("/class-groups/{class_group_id}")
async def get_class_group(
    class_group_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY, narrows_scope=True))],
) -> schemas.ClassGroupOut:
    return schemas.ClassGroupOut.model_validate(
        await structure.get_class_group(session, scope, class_group_id)
    )


@router.post("/class-groups", status_code=status.HTTP_201_CREATED)
async def create_class_group(
    body: schemas.CreateClassGroup,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.manage", ANY, narrows_scope=True))],
) -> schemas.ClassGroupOut:
    return schemas.ClassGroupOut.model_validate(
        await structure.create_class_group(session, scope, body)
    )


@router.patch("/class-groups/{class_group_id}")
async def update_class_group(
    class_group_id: uuid.UUID,
    body: schemas.UpdateClassGroup,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.manage", ANY, narrows_scope=True))],
) -> schemas.ClassGroupOut:
    return schemas.ClassGroupOut.model_validate(
        await structure.update_class_group(session, scope, class_group_id, body)
    )


# ── Course offerings ────────────────────────────────────────────────────────


@router.get("/course-offerings")
async def list_offerings(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
    academic_period_id: Annotated[uuid.UUID | None, Query(alias="academicPeriodId")] = None,
    course_id: Annotated[uuid.UUID | None, Query(alias="courseId")] = None,
) -> DataList[schemas.OfferingSummaryOut]:
    rows = await service.list_offerings(
        session, scope, academic_period_id=academic_period_id, course_id=course_id
    )
    return {"data": rows}


@router.get("/course-offerings/{offering_id}")
async def get_offering(
    offering_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
) -> schemas.OfferingSummaryOut:
    return await service.get_offering(session, scope, offering_id)


@router.post("/course-offerings", status_code=status.HTTP_201_CREATED)
async def create_offering(
    body: schemas.CreateOffering,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("offerings.manage", ANY))],
) -> schemas.OfferingOut:
    return schemas.OfferingOut.model_validate(await service.create_offering(session, scope, body))


# ── Teacher assignments ─────────────────────────────────────────────────────


@router.post("/course-offerings/{offering_id}/teachers", status_code=status.HTTP_201_CREATED)
async def assign_teacher(
    offering_id: uuid.UUID,
    body: schemas.AssignTeacher,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("teacher_assignments.manage", ANY))
    ],
) -> schemas.TeacherAssignedOut:
    assignment_id = await service.assign_teacher(
        session, scope, offering_id, body, identity.user_id
    )
    return {"assignmentId": str(assignment_id)}


@router.delete("/course-offerings/{offering_id}/teachers/{assignment_id}")
async def unassign_teacher(
    offering_id: uuid.UUID,
    assignment_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[
        AccessScope, Depends(require_permission("teacher_assignments.manage", ANY))
    ],
) -> schemas.TeacherUnassignedOut:
    await service.unassign_teacher(session, scope, offering_id, assignment_id)
    return {"ended": True}


# ── Course enrolments ───────────────────────────────────────────────────────


@router.get("/course-offerings/{offering_id}/enrollments")
async def list_offering_pupils(
    offering_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("enrollments.manage", ANY))],
) -> DataList[schemas.OfferingPupilOut]:
    return {"data": await service.list_offering_pupils(session, scope, offering_id)}


@router.post("/course-offerings/{offering_id}/enrollments", status_code=status.HTTP_201_CREATED)
async def enrol_students(
    offering_id: uuid.UUID,
    body: schemas.EnrolStudents,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("enrollments.manage", ANY))],
) -> schemas.EnrolResultOut:
    return await service.enrol_students(session, scope, offering_id, body, identity.user_id)


@router.delete("/course-offerings/{offering_id}/enrollments/{student_id}")
async def drop_enrollment(
    offering_id: uuid.UUID,
    student_id: uuid.UUID,
    body: schemas.DropEnrollment,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("enrollments.manage", ANY))],
) -> schemas.EnrollmentDroppedOut:
    await service.drop_enrollment(session, scope, offering_id, student_id, body)
    return {"dropped": True}


# ── Class membership ────────────────────────────────────────────────────────


@router.get("/class-groups/{class_group_id}/enrollments")
async def list_class_members(
    class_group_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("academic_structure.read", ANY))],
) -> DataList[schemas.ClassMemberOut]:
    return {"data": await service.list_class_members(session, scope, class_group_id)}


@router.post("/class-groups/{class_group_id}/enrollments", status_code=status.HTTP_201_CREATED)
async def add_to_class(
    class_group_id: uuid.UUID,
    body: schemas.AddToClass,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("enrollments.manage", ANY))],
) -> schemas.ClassAddResultOut:
    return await service.add_to_class(session, scope, class_group_id, body, identity.user_id)


# ── Students ────────────────────────────────────────────────────────────────


@router.get("/students")
async def list_students(
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("students.read", ANY))],
    level_id: Annotated[uuid.UUID | None, Query(alias="levelId")] = None,
    class_group_id: Annotated[uuid.UUID | None, Query(alias="classGroupId")] = None,
    student_status: Annotated[str | None, Query(alias="status")] = None,
    search: Annotated[str | None, Query(max_length=80)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> DataList[schemas.StudentOut]:
    return {
        "data": await service.list_students(
            session,
            scope,
            level_id=level_id,
            class_group_id=class_group_id,
            status=student_status,
            search=search,
            limit=limit,
        )
    }


@router.get("/students/{student_id}")
async def get_student(
    student_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("students.read", ANY))],
) -> schemas.StudentDetailOut:
    return await service.get_student(session, scope, student_id)


@router.post("/students", status_code=status.HTTP_201_CREATED)
async def create_student(
    body: schemas.CreateStudent,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("students.manage", ANY))],
) -> schemas.StudentCreatedOut:
    return await service.create_student(session, scope, body)


@router.patch("/students/{student_id}")
async def update_student(
    student_id: uuid.UUID,
    body: schemas.UpdateStudent,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("students.manage", ANY))],
) -> schemas.StudentUpdatedOut:
    return await service.update_student(session, scope, student_id, body)
