"""Changing a mark after its report card is published — schema §13, API §14.

A TEACHER asks (for a subject they teach), with a reason. An ADMINISTRATOR
who is someone else approves, with a fresh step-up, and the change is applied
in the same transaction:

    1. the mark is changed, and its revision names the amendment
    2. the pupil's result for the subject is recomputed
    3. the published card is archived whole to report_card_revisions, then
       reissued as version + 1 with the new line and the new averages

The database refuses each of those writes unless this transaction names an
APPROVED amendment that matches it exactly (migration
20261025120000_grade_amendments). That is the guarantee; the checks here
exist to say what is wrong in a sentence.

POSITIONS ARE NOT RECOMPUTED. A pupil's position is relative to classmates
whose cards are already in parents' hands; moving one pupil would silently
make other published cards wrong. The amended card keeps the positions it was
published with, and says which version it is.
"""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import AcademicPeriod, Course, CourseEnrollment, CourseOffering
from app.models.enums import (
    AccessCondition,
    AmendmentStatus,
    CourseEnrollmentStatus,
    MarkSpecialCode,
    PeriodType,
    ReportStatus,
    ResultStatus,
)
from app.models.identity import User
from app.models.people import Student
from app.models.reports import (
    ReportCard,
    ReportCardLine,
    ReportCardLineComponent,
    ReportCardRevision,
)
from app.models.results import AssessmentComponent, CourseResult, GradeAmendment, Mark
from app.reports import builder
from app.reports.service import semester_columns
from app.results import schemas
from app.results.grading import MarkValue, Total, band_for, compute_total, round_half_up
from app.results.marks_service import _load_offering, _require_assigned


# ── Asking ──────────────────────────────────────────────────────────────────


async def request(
    session: AsyncSession, scope: AccessScope, body: schemas.RequestAmendment, requested_by: uuid.UUID
) -> schemas.AmendmentOut:
    _require_assigned(scope, body.course_offering_id)
    context = await _load_offering(session, body.course_offering_id)

    enrollment = await session.scalar(
        select(CourseEnrollment).where(
            CourseEnrollment.course_offering_id == body.course_offering_id,
            CourseEnrollment.student_id == body.student_id,
            CourseEnrollment.status != CourseEnrollmentStatus.DROPPED,
        )
    )
    if enrollment is None:
        raise ProblemError.not_found("That pupil")
    result = await session.scalar(
        select(CourseResult).where(CourseResult.course_enrollment_id == enrollment.id)
    )
    if result is None or result.status != ResultStatus.LOCKED:
        raise ProblemError(
            "STATE_INVALID",
            "That result has not been published yet, so change the mark in the marks grid instead.",
        )
    card = await _published_card_for(session, result.id)
    if card is None:
        raise ProblemError(
            "STATE_INVALID",
            "That pupil's report card is not published (it may have been withdrawn), so there "
            "is nothing to amend.",
        )

    component = next((c for c in context.components if c.id == body.assessment_component_id), None)
    if component is None:
        raise ProblemError.not_found("That part of the marking scheme")
    if body.new_raw_score is not None and body.new_raw_score > component.max_raw_score:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{component.name} is marked out of {component.max_raw_score.normalize():f}.",
        )

    marks = await _marks_for(session, enrollment.id)
    current = marks.get(component.id)
    old_raw = current.raw_score if current else None
    old_code = MarkSpecialCode(current.special_code) if current and current.special_code else None
    new_code = MarkSpecialCode(body.new_special_code) if body.new_special_code else None
    if old_raw == body.new_raw_score and old_code == new_code:
        raise ProblemError("UNPROCESSABLE", "That is already the mark.")

    new_total, new_band = _recalculate(context, marks, component.id, body.new_raw_score, new_code)
    amendment = GradeAmendment(
        course_result_id=result.id,
        report_card_id=card.id,
        assessment_component_id=component.id,
        old_raw_score=old_raw,
        new_raw_score=body.new_raw_score,
        old_special_code=old_code,
        new_special_code=new_code,
        old_total=result.total_score,
        new_total=new_total,
        old_grade_label=result.grade_label,
        new_grade_label=new_band.grade_label if new_band else None,
        reason=body.reason,
        status=AmendmentStatus.REQUESTED,
        requested_by=requested_by,
    )
    session.add(amendment)
    try:
        await session.flush()
        await session.refresh(amendment)
    except IntegrityError as error:
        await session.rollback()
        if "grade_amendments_one_open_per_mark" in str(error.orig):
            raise ProblemError(
                "STATE_INVALID", "A change to this mark is already waiting for approval."
            ) from error
        raise
    return (await _views(session, [amendment]))[0]


async def list_for_offering(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> list[schemas.AmendmentOut]:
    _require_assigned(scope, offering_id)
    rows = await session.scalars(
        select(GradeAmendment)
        .join(CourseResult, CourseResult.id == GradeAmendment.course_result_id)
        .where(CourseResult.course_offering_id == offering_id)
        .order_by(GradeAmendment.created_at.desc())
    )
    return await _views(session, list(rows.all()))


async def list_all(
    session: AsyncSession, scope: AccessScope, status: AmendmentStatus | None
) -> list[schemas.AmendmentOut]:
    scope.require(AccessCondition.ANY_IN_SCOPE, "see grade amendments")
    stmt = select(GradeAmendment)
    if status is not None:
        stmt = stmt.where(GradeAmendment.status == status)
    # Waiting ones oldest first, so nobody's request sits at the bottom.
    order = GradeAmendment.created_at.asc() if status == AmendmentStatus.REQUESTED else GradeAmendment.created_at.desc()
    rows = await session.scalars(stmt.order_by(order).limit(200))
    return await _views(session, list(rows.all()))


# ── Deciding ────────────────────────────────────────────────────────────────


async def reject(
    session: AsyncSession,
    scope: AccessScope,
    amendment_id: uuid.UUID,
    reason: str,
    rejected_by: uuid.UUID,
) -> schemas.AmendmentOut:
    scope.require(AccessCondition.ANY_IN_SCOPE, "decide on grade amendments")
    amendment = await _waiting(session, amendment_id, rejected_by)
    amendment.status = AmendmentStatus.REJECTED
    amendment.rejected_by = rejected_by
    amendment.rejected_at = dt.datetime.now(dt.UTC)
    amendment.rejection_reason = reason.strip()
    await session.flush()
    return (await _views(session, [amendment]))[0]


async def approve(
    session: AsyncSession, scope: AccessScope, amendment_id: uuid.UUID, approved_by: uuid.UUID
) -> schemas.AmendmentOut:
    """Approves AND applies, in one transaction. APPROVED is never seen at rest."""
    scope.require(AccessCondition.ANY_IN_SCOPE, "decide on grade amendments")
    amendment = await _waiting(session, amendment_id, approved_by)
    result = await session.get(CourseResult, amendment.course_result_id)
    card = await session.get(ReportCard, amendment.report_card_id)
    assert result is not None and card is not None
    if card.status != ReportStatus.PUBLISHED:
        raise ProblemError(
            "STATE_INVALID",
            "That report card is no longer published, so the change cannot be applied to it.",
        )

    now = dt.datetime.now(dt.UTC)
    # The key the triggers look for, for this transaction only.
    await session.execute(
        text("SELECT set_config('sms.grade_amendment_id', :id, true)"), {"id": str(amendment.id)}
    )
    amendment.status = AmendmentStatus.APPROVED
    amendment.approved_by = approved_by
    amendment.approved_at = now
    await session.flush()

    context = await _load_offering(session, result.course_offering_id)
    marks = await _marks_for(session, result.course_enrollment_id)

    # 1. The mark.
    mark = marks.get(amendment.assessment_component_id)
    if mark is None:
        mark = Mark(
            course_enrollment_id=result.course_enrollment_id,
            assessment_component_id=amendment.assessment_component_id,
            course_offering_id=result.course_offering_id,
            entered_by=approved_by,
        )
        session.add(mark)
    else:
        mark.updated_by = approved_by
        mark.version += 1
    mark.raw_score = amendment.new_raw_score
    mark.special_code = amendment.new_special_code
    await session.flush()

    # 2. The result. Position stays as published: see the module docstring.
    marks[amendment.assessment_component_id] = mark
    total, band = _recalculate(context, marks)
    grade_point = band.grade_point if band else None
    credit_hours = context.offering.credit_hours
    result.total_score = total
    result.grading_scale_band_id = band.id if band else None  # type: ignore[assignment]
    result.grade_label = band.grade_label if band else None
    result.grade_point = grade_point
    result.credit_hours = credit_hours if grade_point is not None else None
    result.quality_points = (
        grade_point * credit_hours if grade_point is not None and credit_hours is not None else None
    )
    result.is_pass = band.is_pass if band else None
    result.computed_at = now
    result.version += 1
    await session.flush()

    # 3. The card: archive the version parents have read, then reissue.
    await _reissue(session, card, result, mark, amendment, approved_by, now)

    amendment.status = AmendmentStatus.APPLIED
    amendment.applied_at = now
    amendment.new_total = total
    amendment.new_grade_label = band.grade_label if band else None
    amendment.report_card_version = card.version
    await session.flush()
    return (await _views(session, [amendment]))[0]


async def _reissue(
    session: AsyncSession,
    card: ReportCard,
    result: CourseResult,
    mark: Mark,
    amendment: GradeAmendment,
    approved_by: uuid.UUID,
    now: dt.datetime,
) -> None:
    lines = list(
        (
            await session.scalars(
                select(ReportCardLine)
                .where(ReportCardLine.report_card_id == card.id)
                .order_by(ReportCardLine.sort_order)
            )
        ).all()
    )
    components = list(
        (
            await session.scalars(
                select(ReportCardLineComponent).where(
                    ReportCardLineComponent.report_card_line_id.in_([line.id for line in lines])
                )
            )
        ).all()
    )
    session.add(
        ReportCardRevision(
            report_card_id=card.id,
            version=card.version,
            snapshot=_snapshot(card, lines, components),
            originally_published_at=card.published_at or now,
            superseded_by=approved_by,
            reason=amendment.reason,
        )
    )
    await session.flush()

    line = next(line for line in lines if line.course_result_id == result.id)
    line.total_score = result.total_score
    line.grade_label = result.grade_label
    line.grade_point = result.grade_point
    line.quality_points = result.quality_points
    line.is_pass = result.is_pass

    component = await session.get(AssessmentComponent, amendment.assessment_component_id)
    assert component is not None
    for row in components:
        if row.report_card_line_id == line.id and row.component_code == component.code:
            row.raw_score = mark.raw_score
            row.special_code = mark.special_code
            row.weighted_score = (
                round_half_up(mark.raw_score / row.max_raw_score * row.weight_percent, 2)
                if mark.raw_score is not None
                else None
            )
    await session.flush()

    for_card = [
        builder.ResultForCard(
            total_score=line_.total_score,
            grade_point=line_.grade_point,
            credit_hours=line_.credit_hours,
            quality_points=line_.quality_points,
            is_pass=line_.is_pass,
        )
        for line_ in lines
    ]
    term = builder.aggregate_term(for_card)
    card.total_score_sum = term.total_score_sum
    card.overall_average = term.overall_average
    if card.period_type == PeriodType.SEMESTER:
        period = await session.get(AcademicPeriod, card.academic_period_id)
        assert period is not None
        for key, value in (
            await semester_columns(session, card.student_id, period, builder.aggregate_semester(for_card))
        ).items():
            setattr(card, key, value)
    card.version += 1
    card.published_at = now
    card.published_by = approved_by
    await session.flush()


# ── Helpers ─────────────────────────────────────────────────────────────────


async def _waiting(session: AsyncSession, amendment_id: uuid.UUID, decided_by: uuid.UUID) -> GradeAmendment:
    amendment = await session.get(GradeAmendment, amendment_id)
    if amendment is None:
        raise ProblemError.not_found("That grade amendment")
    if amendment.status != AmendmentStatus.REQUESTED:
        raise ProblemError("STATE_INVALID", "That grade amendment has already been decided.")
    # The database refuses this too (CHECK). Said here in a sentence.
    if amendment.requested_by == decided_by:
        raise ProblemError(
            "PERMISSION_DENIED",
            "A change you asked for must be decided by somebody else.",
        )
    return amendment


async def _published_card_for(session: AsyncSession, result_id: uuid.UUID) -> ReportCard | None:
    return await session.scalar(
        select(ReportCard)
        .join(ReportCardLine, ReportCardLine.report_card_id == ReportCard.id)
        .where(ReportCardLine.course_result_id == result_id, ReportCard.status == ReportStatus.PUBLISHED)
    )


async def _marks_for(session: AsyncSession, enrollment_id: uuid.UUID) -> dict[uuid.UUID, Mark]:
    rows = await session.scalars(select(Mark).where(Mark.course_enrollment_id == enrollment_id))
    return {m.assessment_component_id: m for m in rows.all()}


def _recalculate(context, marks: dict[uuid.UUID, Mark], component_id=None, raw=None, code=None):
    """The total and band, with one mark replaced if given."""
    values = []
    for c in context.components:
        if component_id is not None and c.id == component_id:
            values.append(MarkValue(c.id, raw, str(code) if code else None))  # type: ignore[arg-type]
            continue
        m = marks.get(c.id)
        if m is not None:
            values.append(MarkValue(c.id, m.raw_score, str(m.special_code) if m.special_code else None))  # type: ignore[arg-type]
    outcome = compute_total(context.weights, values, context.scale.score_decimals)
    total = outcome.total if isinstance(outcome, Total) else None
    return total, band_for(context.bands, total) if total is not None else None


def _plain(value):
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (dt.datetime, dt.date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if hasattr(value, "value"):
        return value.value
    return value


def _columns(row) -> dict[str, object]:
    return {c.key: _plain(getattr(row, c.key)) for c in row.__table__.columns}


def _snapshot(card: ReportCard, lines: list[ReportCardLine], components: list[ReportCardLineComponent]) -> dict:
    """The whole card as parents saw it, in plain JSON."""
    return {
        "card": _columns(card),
        "lines": [
            {
                **_columns(line),
                "components": [_columns(c) for c in components if c.report_card_line_id == line.id],
            }
            for line in lines
        ],
    }


async def _views(session: AsyncSession, amendments: list[GradeAmendment]) -> list[schemas.AmendmentOut]:
    if not amendments:
        return []
    result_ids = {a.course_result_id for a in amendments}
    rows = await session.execute(
        select(CourseResult, CourseOffering, Course, Student, User)
        .join(CourseOffering, CourseOffering.id == CourseResult.course_offering_id)
        .join(Course, Course.id == CourseOffering.course_id)
        .join(Student, Student.id == CourseResult.student_id)
        .join(User, User.id == Student.user_id)
        .where(CourseResult.id.in_(result_ids))
    )
    about = {r.id: (o, c, s, u) for r, o, c, s, u in rows.all()}
    components = {
        c.id: c
        for c in (
            await session.scalars(
                select(AssessmentComponent).where(
                    AssessmentComponent.id.in_({a.assessment_component_id for a in amendments})
                )
            )
        ).all()
    }
    people_ids = {a.requested_by for a in amendments} | {
        p for a in amendments for p in (a.approved_by, a.rejected_by) if p
    }
    people = {
        u.id: f"{u.first_name} {u.last_name}"
        for u in (await session.scalars(select(User).where(User.id.in_(people_ids)))).all()
    }

    views = []
    for a in amendments:
        offering, course, student, user = about[a.course_result_id]
        component = components[a.assessment_component_id]
        decided_by = a.approved_by or a.rejected_by
        views.append(
            schemas.AmendmentOut(
                id=a.id,
                status=str(a.status),
                course_offering_id=offering.id,
                course_code=course.code,
                course_name=course.name,
                student_id=student.id,
                student_name=f"{user.first_name} {user.last_name}",
                admission_number=student.admission_number,
                component_code=component.code,
                component_name=component.name,
                max_raw_score=component.max_raw_score,
                old_raw_score=a.old_raw_score,
                new_raw_score=a.new_raw_score,
                old_special_code=str(a.old_special_code) if a.old_special_code else None,
                new_special_code=str(a.new_special_code) if a.new_special_code else None,
                old_total=a.old_total,
                new_total=a.new_total,
                old_grade_label=a.old_grade_label,
                new_grade_label=a.new_grade_label,
                reason=a.reason,
                requested_by_name=people.get(a.requested_by, "Someone"),
                requested_at=a.created_at,
                decided_by_name=people.get(decided_by) if decided_by else None,
                decided_at=a.approved_at or a.rejected_at,
                rejection_reason=a.rejection_reason,
                report_card_version=a.report_card_version,
            )
        )
    return views
