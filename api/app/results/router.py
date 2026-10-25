"""Marks and results — 02-api-surface.md §12.

The marking routes are ASSIGNED, which only a TEACHER holds: a teacher marks
the classes they teach and nothing else. The scheme routes are ANY_IN_SCOPE
and belong to administrators, because deciding that the exam is worth 70% is
a different job from marking the exam.

Grading scales are SUPERADMIN-only and behind a fresh step-up. Changing how
scores become grades restates every result the scale has ever graded, so
holding the role is not enough: the caller proves, within the last ten
minutes, that they are still the person who holds it. The one exception is
reading the ACTIVE scales, which whoever sets a subject's marking needs.
"""

from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, status

from app.auth.dependencies import IdentityDep, SessionDep, require_permission
from app.auth.scope import AccessScope
from app.common.schemas import DataList
from app.models.enums import AccessCondition
from app.results import assessment_service, marks_service, schemas

ANY = AccessCondition.ANY_IN_SCOPE
ASSIGNED = AccessCondition.ASSIGNED

router = APIRouter(tags=["marks"])


# ── Marking ─────────────────────────────────────────────────────────────────


@router.get("/course-offerings/{offering_id}/marks")
async def get_grid(
    offering_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("marks.read", ASSIGNED))],
) -> schemas.MarksGridOut:
    """The marks-entry grid: components across, pupils down."""
    return await marks_service.get_grid(session, scope, offering_id)


@router.put("/course-offerings/{offering_id}/marks")
async def enter_marks(
    offering_id: uuid.UUID,
    body: schemas.EnterMarks,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("marks.enter", ASSIGNED))],
) -> schemas.MarksRecordedOut:
    return await marks_service.enter_marks(session, scope, offering_id, body, identity.user_id)


@router.get("/course-offerings/{offering_id}/results")
async def list_results(
    offering_id: uuid.UUID,
    session: SessionDep,
    scope: Annotated[AccessScope, Depends(require_permission("marks.read", ASSIGNED))],
) -> DataList[schemas.CourseResultOut]:
    rows = await marks_service.list_results(session, scope, offering_id)
    return DataList(data=[schemas.CourseResultOut.model_validate(r) for r in rows])


@router.post("/course-offerings/{offering_id}/results/submit")
async def submit_results(
    offering_id: uuid.UUID,
    body: schemas.SubmitResults,
    session: SessionDep,
    identity: IdentityDep,
    scope: Annotated[AccessScope, Depends(require_permission("results.submit", ASSIGNED))],
) -> schemas.SubmittedOut:
    submitted = await marks_service.submit_results(
        session, scope, offering_id, body, identity.user_id
    )
    return schemas.SubmittedOut(submitted=submitted)


# ── Configuration ───────────────────────────────────────────────────────────

SchemeScope = Annotated[
    AccessScope, Depends(require_permission("assessment_schemes.manage", ANY))
]
ScaleScope = Annotated[AccessScope, Depends(require_permission("grading_scales.manage", ANY))]


@router.get("/assessment-schemes")
async def list_schemes(session: SessionDep, scope: SchemeScope) -> DataList[schemas.SchemeOut]:
    return DataList(data=await assessment_service.list_schemes(session, scope))


@router.post("/assessment-schemes", status_code=status.HTTP_201_CREATED)
async def create_scheme(
    body: schemas.CreateScheme, session: SessionDep, scope: SchemeScope
) -> schemas.SchemeOut:
    return await assessment_service.create_scheme(session, scope, body)


@router.put("/course-offerings/{offering_id}/assessment-scheme")
async def attach_scheme(
    offering_id: uuid.UUID,
    body: schemas.AttachScheme,
    session: SessionDep,
    scope: SchemeScope,
) -> schemas.AttachedOut:
    return await assessment_service.attach_to_offering(session, scope, offering_id, body)


@router.get("/grading-scales/active")
async def list_active_scales(
    session: SessionDep, scope: SchemeScope
) -> DataList[schemas.GradingScaleOut]:
    """The scales a subject can be graded on, for whoever sets up its marking.

    Choosing a subject's scale is part of setting its marking scheme, which
    administrators do. Creating or replacing a scale is not: that stays with
    the superadmin behind a fresh step-up, because it changes grades. Reading
    one changes nothing, and its bands are printed on report cards anyway.
    """
    return DataList(data=await assessment_service.list_active_scales(session, scope))


@router.get("/grading-scales")
async def list_scales(
    session: SessionDep, scope: ScaleScope
) -> DataList[schemas.GradingScaleOut]:
    return DataList(data=await assessment_service.list_scales(session, scope))


@router.post("/grading-scales", status_code=status.HTTP_201_CREATED)
async def create_scale(
    body: schemas.CreateGradingScale,
    session: SessionDep,
    identity: IdentityDep,
    scope: ScaleScope,
) -> schemas.GradingScaleOut:
    return await assessment_service.create_scale(session, scope, body, identity.user_id)
