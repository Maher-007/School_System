"""Assessment schemes and grading scales — the weightings, as configuration.

Ported from the NestJS ``AssessmentRepository``.

Scoped ANY_IN_SCOPE and held by administrators. A teacher marks against a
scheme; deciding that the exam is worth 70% is somebody else's job, and the
separation is the point: a teacher who could re-weight the scheme could change
a pupil's grade without touching a single mark.

GRADING SCALES sit behind ``grading_scales.manage``, which is SUPERADMIN-only
and requires a fresh step-up. Changing how scores become grades is the most
retroactive act in the system: it restates every result the scale has graded.

ONE DIFFERENCE FROM THE NODE VERSION, and it is a fix. There, creating a scale
that superseded another was three separate writes; a failure after the second
left the old scale retired and the new one never activated. Here the request
is one transaction, so it all happens or none of it does.
"""

from __future__ import annotations

import uuid

from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import CourseOffering
from app.models.enums import (
    AccessCondition,
    ComponentGroup,
    ConfigStatus,
    GradingScaleType,
)
from app.models.results import (
    AssessmentComponent,
    AssessmentScheme,
    GradingScale,
    GradingScaleBand,
    Mark,
)
from app.results import schemas


async def _check_deferred(session: AsyncSession, message: str) -> None:
    """Runs the deferred constraint triggers NOW, inside the request.

    The weights-sum-to-100 rule is a DEFERRABLE trigger, checked at commit —
    and the commit happens after the handler has returned, where a failure
    can no longer become a sentence. Making the constraints immediate here
    surfaces it while there is still a response to write.
    """
    try:
        await session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    except DBAPIError as error:
        raise ProblemError("UNPROCESSABLE", message) from error


# ── Schemes ─────────────────────────────────────────────────────────────────


async def scheme_view(session: AsyncSession, scheme: AssessmentScheme) -> schemas.SchemeOut:
    components = await session.scalars(
        select(AssessmentComponent)
        .where(AssessmentComponent.assessment_scheme_id == scheme.id)
        .order_by(AssessmentComponent.sort_order)
    )
    return schemas.SchemeOut(
        id=scheme.id,
        name=scheme.name,
        level_id=scheme.level_id,
        course_id=scheme.course_id,
        is_default=scheme.is_default,
        status=str(scheme.status),
        locked_at=scheme.locked_at,
        components=[schemas.ComponentOut.model_validate(c) for c in components.all()],
    )


async def list_schemes(session: AsyncSession, scope: AccessScope) -> list[schemas.SchemeOut]:
    scope.require(AccessCondition.ANY_IN_SCOPE, "list marking schemes")
    rows = await session.scalars(
        select(AssessmentScheme).order_by(
            AssessmentScheme.level_id.nulls_first(), AssessmentScheme.name
        )
    )
    return [await scheme_view(session, s) for s in rows.all()]


async def create_scheme(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateScheme
) -> schemas.SchemeOut:
    """Creates the scheme and its components, then activates it.

    DRAFT while the components go in, ACTIVE once they are all there: the
    weights-sum-to-100 rule is a property of the whole scheme, and creating it
    ACTIVE would ask the database to check a total that does not exist yet.
    """
    scope.require(AccessCondition.ANY_IN_SCOPE, "create a marking scheme")
    if body.course_id and not body.level_id:
        raise ProblemError(
            "UNPROCESSABLE",
            "A course-specific scheme must also name the level the course belongs to.",
        )

    scheme = AssessmentScheme(
        name=body.name.strip(),
        level_id=body.level_id,
        course_id=body.course_id,
        is_default=body.is_default,
        status=ConfigStatus.DRAFT,
    )
    session.add(scheme)
    try:
        await session.flush()
        for index, component in enumerate(body.components):
            session.add(
                AssessmentComponent(
                    assessment_scheme_id=scheme.id,
                    code=component.code,
                    name=component.name,
                    component_group=ComponentGroup(component.component_group),
                    weight_percent=component.weight_percent,
                    max_raw_score=component.max_raw_score,
                    is_required=component.is_required,
                    sort_order=index,
                )
            )
        await session.flush()
        scheme.status = ConfigStatus.ACTIVE
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if "one_default_per_scope" in str(error.orig):
            raise ProblemError(
                "STATE_INVALID",
                "There is already a default marking scheme for that level and course.",
            ) from error
        raise
    await _check_deferred(session, "Component weights must add up to exactly 100%.")
    return await scheme_view(session, scheme)


async def attach_to_offering(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    body: schemas.AttachScheme,
) -> schemas.AttachedOut:
    """Fixes how this subject will be marked and graded this term.

    Refused once marks exist. Re-pointing an offering at a different scheme
    afterwards would restate every total already computed, retroactively and
    without a trace.
    """
    scope.require(AccessCondition.ANY_IN_SCOPE, "set a subject's marking scheme")
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")

    scheme = await session.get(AssessmentScheme, body.assessment_scheme_id)
    if scheme is None:
        raise ProblemError.not_found("That marking scheme")
    scale = await session.get(GradingScale, body.grading_scale_id)
    if scale is None:
        raise ProblemError.not_found("That grading scale")

    marks = await session.scalar(
        select(func.count()).select_from(Mark).where(Mark.course_offering_id == offering_id)
    )
    if marks:
        raise ProblemError(
            "STATE_INVALID",
            "Marks have already been entered for this subject, so its marking scheme "
            "cannot be changed.",
        )
    if scheme.status != ConfigStatus.ACTIVE or scale.status != ConfigStatus.ACTIVE:
        raise ProblemError(
            "STATE_INVALID",
            "A marking scheme and grading scale must both be active before they can be used.",
        )

    # A scheme or scale restricted to another level would grade this subject
    # on somebody else's rules — SHS bands applied to a University course.
    if scheme.level_id is not None and scheme.level_id != offering.level_id:
        raise ProblemError("UNPROCESSABLE", "That marking scheme belongs to a different level.")
    if scheme.course_id is not None and scheme.course_id != offering.course_id:
        raise ProblemError("UNPROCESSABLE", "That marking scheme belongs to a different course.")
    if scale.level_id is not None and scale.level_id != offering.level_id:
        raise ProblemError("UNPROCESSABLE", "That grading scale belongs to a different level.")

    offering.assessment_scheme_id = scheme.id
    offering.grading_scale_id = scale.id
    await session.flush()
    return schemas.AttachedOut(
        course_offering_id=offering.id,
        assessment_scheme_id=scheme.id,
        grading_scale_id=scale.id,
    )


# ── Grading scales ──────────────────────────────────────────────────────────


async def scale_view(session: AsyncSession, scale: GradingScale) -> schemas.GradingScaleOut:
    bands = await session.scalars(
        select(GradingScaleBand)
        .where(GradingScaleBand.grading_scale_id == scale.id)
        .order_by(GradingScaleBand.sort_order)
    )
    return schemas.GradingScaleOut(
        id=scale.id,
        name=scale.name,
        level_id=scale.level_id,
        scale_type=str(scale.scale_type),
        version=scale.version,
        supersedes_id=scale.supersedes_id,
        pass_mark=scale.pass_mark,
        score_decimals=scale.score_decimals,
        status=str(scale.status),
        description=scale.description,
        bands=[schemas.BandOut.model_validate(b) for b in bands.all()],
    )


async def list_scales(session: AsyncSession, scope: AccessScope) -> list[schemas.GradingScaleOut]:
    scope.require(AccessCondition.ANY_IN_SCOPE, "list grading scales")
    rows = await session.scalars(
        select(GradingScale).order_by(GradingScale.level_id.nulls_first(), GradingScale.name)
    )
    return [await scale_view(session, s) for s in rows.all()]


async def list_active_scales(
    session: AsyncSession, scope: AccessScope
) -> list[schemas.GradingScaleOut]:
    scope.require(AccessCondition.ANY_IN_SCOPE, "list grading scales")
    rows = await session.scalars(
        select(GradingScale)
        .where(GradingScale.status == ConfigStatus.ACTIVE)
        .order_by(GradingScale.level_id.nulls_first(), GradingScale.name)
    )
    return [await scale_view(session, s) for s in rows.all()]


async def create_scale(
    session: AsyncSession,
    scope: AccessScope,
    body: schemas.CreateGradingScale,
    created_by: uuid.UUID,
) -> schemas.GradingScaleOut:
    """Creates a scale and its bands, then activates it.

    There is no update, and that is the design. A scale in use is immutable —
    editing "A1 starts at 80" to 75 would restate report cards already in
    parents' hands. Corrections create a NEW VERSION via ``supersedesId``.
    """
    scope.require(AccessCondition.ANY_IN_SCOPE, "create a grading scale")
    scale_type = GradingScaleType(body.scale_type)

    version = 1
    previous: GradingScale | None = None
    if body.supersedes_id:
        previous = await session.get(GradingScale, body.supersedes_id)
        if previous is None:
            raise ProblemError.not_found("That grading scale")
        if previous.scale_type != scale_type:
            raise ProblemError(
                "UNPROCESSABLE",
                "A new version of a scale must be of the same type as the one it replaces.",
            )
        version = previous.version + 1

    scale = GradingScale(
        name=body.name.strip(),
        level_id=body.level_id,
        scale_type=scale_type,
        pass_mark=body.pass_mark,
        score_decimals=body.score_decimals,
        description=body.description,
        supersedes_id=body.supersedes_id,
        version=version,
        status=ConfigStatus.DRAFT,
        created_by=created_by,
    )
    session.add(scale)
    await session.flush()

    # Highest first, so sort_order reads top grade to bottom.
    for index, band in enumerate(sorted(body.bands, key=lambda b: b.min_score, reverse=True)):
        session.add(
            GradingScaleBand(
                grading_scale_id=scale.id,
                # Half of the composite key to the scale; copied, never chosen.
                scale_type=scale_type,
                min_score=band.min_score,
                grade_label=band.grade_label,
                grade_point=band.grade_point,
                interpretation=band.interpretation,
                is_pass=band.is_pass,
                sort_order=index,
            )
        )
    await session.flush()

    # Retire the scale this one replaces, so nothing new is graded on it while
    # everything already graded keeps pointing at it.
    if previous is not None:
        previous.status = ConfigStatus.RETIRED

    # The completeness trigger checks the bands at the moment of activation.
    scale.status = ConfigStatus.ACTIVE
    await session.flush()
    return await scale_view(session, scale)
