"""Marks and results — schema §13, 02-api-surface.md §12.

Ported from the NestJS ``MarksRepository``.

Scoped ASSIGNED, like attendance: a teacher enters marks for the classes they
actually teach and nothing else, resolved from live assignment rows on every
request.

TWO THINGS ARE DELIBERATE.

First, RESULTS ARE RECOMPUTED ON EVERY WRITE, in the same transaction as the
marks. A separate "recompute" step would leave a window in which the stored
totals disagree with the marks they come from.

Second, THIS IS THE DRAFT LAYER. Nothing here is visible to a parent or a
pupil. What they see is the report card, a snapshot taken at publication, so a
teacher correcting a total on Tuesday afternoon does not flicker on somebody's
phone.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import CourseEnrollment, CourseOffering
from app.models.enums import (
    AccessCondition,
    ConfigStatus,
    CourseEnrollmentStatus,
    MarkSpecialCode,
    ResultStatus,
)
from app.models.identity import User
from app.models.people import Student
from app.models.results import (
    AssessmentComponent,
    AssessmentScheme,
    CourseResult,
    GradingScale,
    GradingScaleBand,
    Mark,
)
from app.results import schemas
from app.results.grading import (
    Band,
    ComponentWeight,
    MarkValue,
    Total,
    assign_positions,
    band_for,
    compute_total,
)

_LIVE = (CourseEnrollmentStatus.REGISTERED, CourseEnrollmentStatus.COMPLETED)


@dataclass
class _Offering:
    """The columns the grading pass needs, loaded once per call."""

    offering: CourseOffering
    scheme: AssessmentScheme
    scale: GradingScale
    components: list[AssessmentComponent]
    bands: list[Band]

    @property
    def weights(self) -> list[ComponentWeight]:
        return [
            ComponentWeight(c.id, c.code, c.weight_percent, c.max_raw_score, c.is_required)
            for c in self.components
        ]


@dataclass
class _Enrolled:
    id: uuid.UUID
    student_id: uuid.UUID
    first_name: str
    last_name: str
    admission_number: str


def _plain(value: Decimal) -> str:
    """30.00 as "30" and 12.50 as "12.5" — never "3E+1", which is what
    ``Decimal.normalize`` alone prints for a round number."""
    return format(value.normalize(), "f")


def _require_assigned(scope: AccessScope, offering_id: uuid.UUID) -> None:
    """NOT_FOUND rather than FORBIDDEN, so the timetable cannot be mapped."""
    scope.require(AccessCondition.ASSIGNED, "work with marks")
    if offering_id not in scope.assigned_offering_ids:
        raise ProblemError.not_found("That subject")


async def _load_offering(session: AsyncSession, offering_id: uuid.UUID) -> _Offering:
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")

    # The offering is reachable — the caller teaches it — so this is a real
    # configuration problem to report, not a scope boundary to conceal.
    scheme = (
        await session.get(AssessmentScheme, offering.assessment_scheme_id)
        if offering.assessment_scheme_id
        else None
    )
    scale = (
        await session.get(GradingScale, offering.grading_scale_id)
        if offering.grading_scale_id
        else None
    )
    if scheme is None or scale is None:
        raise ProblemError(
            "STATE_INVALID",
            "This subject has no marking scheme or grading scale set yet, so marks cannot be "
            "entered. An administrator needs to attach one.",
        )
    if scheme.status != ConfigStatus.ACTIVE or scale.status != ConfigStatus.ACTIVE:
        raise ProblemError(
            "STATE_INVALID",
            "This subject's marking scheme or grading scale is not active, so marks cannot "
            "be entered against it.",
        )

    components = await session.scalars(
        select(AssessmentComponent)
        .where(AssessmentComponent.assessment_scheme_id == scheme.id)
        .order_by(AssessmentComponent.sort_order)
    )
    bands = await session.scalars(
        select(GradingScaleBand).where(GradingScaleBand.grading_scale_id == scale.id)
    )
    return _Offering(
        offering=offering,
        scheme=scheme,
        scale=scale,
        components=list(components.all()),
        bands=[
            Band(b.id, b.min_score, b.grade_label, b.grade_point, b.is_pass) for b in bands.all()
        ],
    )


async def _live_enrollments(session: AsyncSession, offering_id: uuid.UUID) -> list[_Enrolled]:
    """Pupils whose marks count.

    A dropped enrolment is excluded, so somebody who left the subject in week
    three does not sit in the grid collecting zeros and depressing everyone
    else's position.
    """
    rows = await session.execute(
        select(CourseEnrollment.id, CourseEnrollment.student_id, Student, User)
        .join(Student, CourseEnrollment.student_id == Student.id)
        .join(User, Student.user_id == User.id)
        .where(
            CourseEnrollment.course_offering_id == offering_id,
            CourseEnrollment.status.in_(_LIVE),
            Student.deleted_at.is_(None),
        )
        .order_by(User.last_name, User.first_name)
    )
    return [
        _Enrolled(eid, sid, user.first_name, user.last_name, student.admission_number)
        for eid, sid, student, user in rows.all()
    ]


async def _assert_nothing_locked(session: AsyncSession, enrollment_ids: list[uuid.UUID]) -> None:
    """Refuse the whole batch if any result is already published.

    The database refuses the individual write too. This check exists so the
    refusal is one sentence about publication rather than a trigger firing
    partway through a batch the teacher believed was going to save.
    """
    locked = await session.scalar(
        select(func.count())
        .select_from(CourseResult)
        .where(
            CourseResult.course_enrollment_id.in_(enrollment_ids),
            CourseResult.status == ResultStatus.LOCKED,
        )
    )
    if locked:
        raise ProblemError(
            "STATE_INVALID",
            "These results have been published. Changing a published mark needs a grade "
            "amendment, which a second member of staff has to approve.",
        )


# ── Reading ─────────────────────────────────────────────────────────────────


async def get_grid(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> schemas.MarksGridOut:
    _require_assigned(scope, offering_id)
    context = await _load_offering(session, offering_id)
    enrolled = await _live_enrollments(session, offering_id)
    ids = [e.id for e in enrolled]

    marks = (await session.scalars(select(Mark).where(Mark.course_enrollment_id.in_(ids)))).all()
    results = {
        r.course_enrollment_id: r
        for r in (
            await session.scalars(
                select(CourseResult).where(CourseResult.course_enrollment_id.in_(ids))
            )
        ).all()
    }

    rows = []
    for e in enrolled:
        result = results.get(e.id)
        cells = {
            str(m.assessment_component_id): schemas.MarkCellOut(
                raw_score=m.raw_score,
                special_code=str(m.special_code) if m.special_code else None,
                version=m.version,
            )
            for m in marks
            if m.course_enrollment_id == e.id
        }
        rows.append(
            schemas.GridRowOut(
                student_id=e.student_id,
                course_enrollment_id=e.id,
                first_name=e.first_name,
                last_name=e.last_name,
                admission_number=e.admission_number,
                marks=cells,
                total=result.total_score if result else None,
                grade_label=result.grade_label if result else None,
                position=result.position if result else None,
                position_tied=result.position_tied if result else False,
                status=str(result.status) if result else str(ResultStatus.IN_PROGRESS),
            )
        )

    return schemas.MarksGridOut(
        course_offering_id=offering_id,
        scheme_name=context.scheme.name,
        grading_scale_name=context.scale.name,
        components=[schemas.ComponentOut.model_validate(c) for c in context.components],
        rows=rows,
        submitted=any(r.status != ResultStatus.IN_PROGRESS for r in results.values()),
    )


async def list_results(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> list[CourseResult]:
    _require_assigned(scope, offering_id)
    rows = await session.scalars(
        select(CourseResult)
        .where(CourseResult.course_offering_id == offering_id)
        .order_by(CourseResult.position.nulls_last(), CourseResult.total_score.desc())
    )
    return list(rows.all())


# ── Writing ─────────────────────────────────────────────────────────────────


async def enter_marks(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    body: schemas.EnterMarks,
    entered_by: uuid.UUID,
) -> schemas.MarksRecordedOut:
    """Enter or correct marks, then recompute the whole offering.

    ALL OR NOTHING. Every check below runs before the first write, and the
    request is one transaction besides: "38 of 40 marks saved" leaves the
    teacher no way to find the other two.
    """
    _require_assigned(scope, offering_id)
    context = await _load_offering(session, offering_id)
    enrolled = await _live_enrollments(session, offering_id)
    enrollment_by_student = {e.student_id: e.id for e in enrolled}
    by_component = {c.id: c for c in context.components}

    strangers = [m for m in body.marks if m.student_id not in enrollment_by_student]
    if strangers:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{len(strangers)} pupil(s) in this batch are not enrolled in this subject.",
        )
    if any(m.assessment_component_id not in by_component for m in body.marks):
        raise ProblemError(
            "UNPROCESSABLE",
            "One or more marks name an assessment component that does not belong to this "
            "subject.",
        )
    # Checked here so the reply names the component and its maximum. A trigger
    # repeats the rule, because this check is only as good as the code path
    # that reached it.
    for mark in body.marks:
        component = by_component[mark.assessment_component_id]
        if mark.raw_score is not None and mark.raw_score > component.max_raw_score:
            raise ProblemError(
                "UNPROCESSABLE",
                f"A score of {_plain(mark.raw_score)} is above the maximum of "
                f"{_plain(component.max_raw_score)} for \"{component.code}\".",
            )

    await _assert_nothing_locked(session, [e.id for e in enrolled])

    existing = {
        (m.course_enrollment_id, m.assessment_component_id): m
        for m in (
            await session.scalars(select(Mark).where(Mark.course_offering_id == offering_id))
        ).all()
    }
    for entry in body.marks:
        enrollment_id = enrollment_by_student[entry.student_id]
        code = MarkSpecialCode(entry.special_code) if entry.special_code else None
        mark = existing.get((enrollment_id, entry.assessment_component_id))
        if mark is None:
            session.add(
                Mark(
                    course_enrollment_id=enrollment_id,
                    assessment_component_id=entry.assessment_component_id,
                    course_offering_id=offering_id,
                    raw_score=entry.raw_score,
                    special_code=code,
                    entered_by=entered_by,
                )
            )
        else:
            mark.raw_score = entry.raw_score
            mark.special_code = code
            # Read by the revision trigger as "who changed it".
            mark.updated_by = entered_by
            mark.version += 1
        # One at a time, so the revision trigger records each change in order.
        await session.flush()

    results = await _recompute(session, context, enrolled)
    return schemas.MarksRecordedOut(recorded=len(body.marks), results=results)


async def submit_results(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    body: schemas.SubmitResults,
    submitted_by: uuid.UUID,
) -> int:
    """Hand the offering's results in.

    SUBMITTED is not published — it means the teacher has finished. A result
    with no total cannot be submitted: that is the whole value of the step,
    the moment the missing marks have to be faced rather than surfacing as a
    blank on a printed report card.
    """
    _require_assigned(scope, offering_id)
    context = await _load_offering(session, offering_id)
    enrolled = await _live_enrollments(session, offering_id)
    if not enrolled:
        raise ProblemError(
            "UNPROCESSABLE",
            "Nobody is enrolled in this subject, so there are no results to submit.",
        )
    await _assert_nothing_locked(session, [e.id for e in enrolled])

    remarks = {r.student_id: r.remark for r in body.remarks or []}
    enrolled_students = {e.student_id for e in enrolled}
    unknown = [sid for sid in remarks if sid not in enrolled_students]
    if unknown:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{len(unknown)} remark(s) name a pupil who is not enrolled in this subject.",
        )

    # Recompute first, so what is submitted is what the marks say now.
    await _recompute(session, context, enrolled)
    results = list(
        (
            await session.scalars(
                select(CourseResult).where(
                    CourseResult.course_enrollment_id.in_([e.id for e in enrolled])
                )
            )
        ).all()
    )
    missing = sum(1 for r in results if r.total_score is None) + (len(enrolled) - len(results))
    if missing:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{missing} pupil(s) still have marks outstanding, so these results cannot be "
            "submitted yet.",
        )

    now = dt.datetime.now(dt.UTC)
    for result in results:
        result.status = ResultStatus.SUBMITTED
        result.submitted_by = submitted_by
        result.submitted_at = now
        if result.student_id in remarks:
            result.teacher_remark = remarks[result.student_id]
        result.version += 1
    await session.flush()
    return len(results)


async def _recompute(
    session: AsyncSession, context: _Offering, enrolled: list[_Enrolled]
) -> int:
    """Recompute every result in the offering: total, grade, pass, GPA, rank.

    THE WHOLE OFFERING, not just the pupils whose marks changed, because
    POSITION IS RELATIVE. One pupil's 92 moves everybody below them down.
    """
    ids = [e.id for e in enrolled]
    marks_by_enrollment: dict[uuid.UUID, list[MarkValue]] = {}
    for mark in (await session.scalars(select(Mark).where(Mark.course_enrollment_id.in_(ids)))).all():
        marks_by_enrollment.setdefault(mark.course_enrollment_id, []).append(
            MarkValue(
                mark.assessment_component_id,
                mark.raw_score,
                str(mark.special_code) if mark.special_code else None,  # type: ignore[arg-type]
            )
        )

    totals: dict[object, Decimal | None] = {}
    for e in enrolled:
        outcome = compute_total(
            context.weights, marks_by_enrollment.get(e.id, []), context.scale.score_decimals
        )
        totals[e.id] = outcome.total if isinstance(outcome, Total) else None

    rankings = assign_positions(totals)
    credit_hours = context.offering.credit_hours
    existing = {
        r.course_enrollment_id: r
        for r in (
            await session.scalars(
                select(CourseResult).where(CourseResult.course_enrollment_id.in_(ids))
            )
        ).all()
    }
    now = dt.datetime.now(dt.UTC)

    for e in enrolled:
        total = totals[e.id]
        band = band_for(context.bands, total) if total is not None else None
        ranking = rankings[e.id]

        # Quality points only mean something on a GRADE_POINTS scale with
        # credit hours to weight them — a JHS term has neither, and a zero
        # there would read as a failed course rather than "not applicable".
        grade_point = band.grade_point if band else None
        quality = (
            grade_point * credit_hours
            if grade_point is not None and credit_hours is not None
            else None
        )
        values = {
            "total_score": total,
            "grading_scale_id": context.scale.id,
            "grading_scale_band_id": band.id if band else None,
            "grade_label": band.grade_label if band else None,
            "grade_point": grade_point,
            "credit_hours": credit_hours if grade_point is not None else None,
            "quality_points": quality,
            "is_pass": band.is_pass if band else None,
            "position": ranking.position,
            "position_tied": ranking.tied,
            "computed_at": now,
        }

        result = existing.get(e.id)
        if result is None:
            session.add(
                CourseResult(
                    course_enrollment_id=e.id,
                    course_offering_id=context.offering.id,
                    academic_period_id=context.offering.academic_period_id,
                    student_id=e.student_id,
                    **values,
                )
            )
        else:
            for key, value in values.items():
                setattr(result, key, value)
            result.version += 1

    await session.flush()
    return len(enrolled)
