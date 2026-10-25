"""Terminal reports — schema §14, 02-api-surface.md §13.

Ported from the NestJS ``ReportsRepository``.

Build, review, publish. Three states, and the separation is the point: the
teacher who marked the work does not decide when a parent sees it, and the
administrator who reviewed it may not also publish it.

THE BUILD COPIES EVERYTHING. A line duplicates the subject name, the teacher's
name, the score and the class statistics as they stood at build time. That
duplication is the feature, which is why this reads more like a transcription
than a query.

One difference from the Node version: there, each card was built in its own
transaction, so a failure on the fifth card left four rebuilt and the rest
stale. Here the whole build is the request's one transaction.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.models.academic import (
    AcademicPeriod,
    AcademicYear,
    ClassGroup,
    ClassGroupEnrollment,
    Course,
    CourseOffering,
    CourseOfferingTeacher,
    Level,
)
from app.models.enums import (
    AccessCondition,
    BatchStatus,
    ClassEnrollmentStatus,
    PeriodType,
    ReportStatus,
    ResultStatus,
    SignoffRole,
)
from app.models.identity import User
from app.models.people import Student
from app.models.reports import (
    ReportCard,
    ReportCardBatch,
    ReportCardLine,
    ReportCardLineComponent,
    ReportCardSignoff,
)
from app.models.results import AssessmentComponent, CourseResult, Mark
from app.reports import builder, schemas
from app.results.grading import Ranking, round_half_up

ZERO = Decimal(0)


def _require_institution(scope: AccessScope) -> None:
    """Defence in depth: these routes declare ANY_IN_SCOPE, and a future edit
    that changed a route should not silently widen what this layer will do."""
    scope.require(AccessCondition.ANY_IN_SCOPE, "manage report cards")


async def _load_batch(session: AsyncSession, batch_id: uuid.UUID) -> ReportCardBatch:
    batch = await session.get(ReportCardBatch, batch_id)
    if batch is None:
        raise ProblemError.not_found("That report card batch")
    return batch


# ── Build ───────────────────────────────────────────────────────────────────


@dataclass
class _Stats:
    average: Decimal | None
    highest: Decimal | None
    size: int


async def build_batch(
    session: AsyncSession, scope: AccessScope, body: schemas.BuildBatch
) -> schemas.BuiltOut:
    """Builds — or rebuilds — every DRAFT card for a class in one term.

    REBUILDING IS FREE WHILE DRAFT and impossible afterwards. Only SUBMITTED
    (or LOCKED) results are used: an IN_PROGRESS result is a teacher still
    working, and printing it would publish a number they had not finished
    choosing.
    """
    _require_institution(scope)
    period = await session.get(AcademicPeriod, body.academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")
    class_group = await session.get(ClassGroup, body.class_group_id)
    if class_group is None:
        raise ProblemError.not_found("That class")

    # Building a JHS 2 report from a University semester is nonsense the CHECK
    # constraints would then reject in a confusing way.
    if period.level_id != class_group.level_id:
        raise ProblemError("UNPROCESSABLE", "That term and that class belong to different levels.")
    if period.academic_year_id != class_group.academic_year_id:
        raise ProblemError(
            "UNPROCESSABLE", "That term and that class belong to different academic years."
        )

    batch = await session.scalar(
        select(ReportCardBatch).where(
            ReportCardBatch.academic_period_id == period.id,
            ReportCardBatch.class_group_id == class_group.id,
        )
    )
    if batch is None:
        batch = ReportCardBatch(
            academic_period_id=period.id, class_group_id=class_group.id, status=BatchStatus.DRAFT
        )
        session.add(batch)
        await session.flush()
    elif batch.status == BatchStatus.PUBLISHED:
        raise ProblemError(
            "STATE_INVALID",
            "These report cards have already been published, so they cannot be rebuilt. "
            "Withdraw them first.",
        )

    pupils = list(
        (
            await session.scalars(
                select(ClassGroupEnrollment.student_id)
                .join(Student, Student.id == ClassGroupEnrollment.student_id)
                .where(
                    ClassGroupEnrollment.class_group_id == class_group.id,
                    ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
                    Student.deleted_at.is_(None),
                )
            )
        ).all()
    )
    if not pupils:
        raise ProblemError(
            "UNPROCESSABLE",
            "Nobody is currently enrolled in that class, so there are no report cards to build.",
        )

    not_draft = await session.scalar(
        select(ReportCard.id).where(
            ReportCard.student_id.in_(pupils),
            ReportCard.academic_period_id == period.id,
            ReportCard.status != ReportStatus.DRAFT,
        )
    )
    if not_draft:
        raise ProblemError(
            "STATE_INVALID",
            "One of these report cards is no longer a draft, so the batch cannot be rebuilt.",
        )

    # Everything the cards are built from, in one read: the class is the unit
    # of both the build and the statistics on it.
    results = list(
        (
            await session.scalars(
                select(CourseResult).where(
                    CourseResult.student_id.in_(pupils),
                    CourseResult.academic_period_id == period.id,
                    CourseResult.status.in_((ResultStatus.SUBMITTED, ResultStatus.LOCKED)),
                )
            )
        ).all()
    )
    by_student: dict[uuid.UUID, list[CourseResult]] = {}
    for result in results:
        by_student.setdefault(result.student_id, []).append(result)

    stats = _offering_statistics(results)

    term: dict[uuid.UUID, builder.TermAggregate] = {}
    semester: dict[uuid.UUID, builder.SemesterAggregate] = {}
    for pupil in pupils:
        for_card = [
            builder.ResultForCard(
                total_score=r.total_score,
                grade_point=r.grade_point,
                credit_hours=r.credit_hours,
                quality_points=r.quality_points,
                is_pass=r.is_pass,
            )
            for r in by_student.get(pupil, [])
        ]
        term[pupil] = builder.aggregate_term(for_card)
        if period.period_type == PeriodType.SEMESTER:
            semester[pupil] = builder.aggregate_semester(for_card)

    rankings = builder.rank_by_average({p: term[p].overall_average for p in pupils})
    lines = await _line_sources(session, results)

    skipped: list[uuid.UUID] = []
    built = 0
    for pupil in pupils:
        if not by_student.get(pupil):
            skipped.append(pupil)
            continue
        await _build_card(
            session,
            pupil=pupil,
            period=period,
            batch=batch,
            class_size=len(pupils),
            results=by_student[pupil],
            sources=lines,
            stats=stats,
            term=term[pupil],
            semester=semester.get(pupil),
            ranking=rankings[pupil],
        )
        built += 1

    batch.student_count = built
    batch.status = BatchStatus.DRAFT
    batch.reviewed_by = None
    batch.reviewed_at = None
    await session.flush()
    return schemas.BuiltOut(batch_id=batch.id, cards=built, skipped=skipped)


def _offering_statistics(results: list[CourseResult]) -> dict[uuid.UUID, _Stats]:
    """Per-subject class statistics, computed once so every card quotes the same."""
    scores: dict[uuid.UUID, list[Decimal]] = {}
    sizes: dict[uuid.UUID, int] = {}
    for result in results:
        sizes[result.course_offering_id] = sizes.get(result.course_offering_id, 0) + 1
        if result.total_score is not None:
            scores.setdefault(result.course_offering_id, []).append(result.total_score)
    return {
        offering: _Stats(
            average=builder.class_average(scores.get(offering, [])),
            highest=builder.class_highest(scores.get(offering, [])),
            size=size,
        )
        for offering, size in sizes.items()
    }


@dataclass
class _LineSource:
    """What a subject line copies, per offering."""

    course: Course
    teacher_name: str | None
    components: list[AssessmentComponent]


async def _line_sources(
    session: AsyncSession, results: list[CourseResult]
) -> dict[uuid.UUID, _LineSource]:
    sources: dict[uuid.UUID, _LineSource] = {}
    for offering_id in {r.course_offering_id for r in results}:
        offering = await session.get(CourseOffering, offering_id)
        assert offering is not None
        course = await session.get(Course, offering.course_id)
        assert course is not None
        # The lead teacher first: the enum orders LEAD before CO_TEACHER.
        teacher = (
            await session.execute(
                select(User.first_name, User.last_name)
                .join(CourseOfferingTeacher, CourseOfferingTeacher.teacher_user_id == User.id)
                .where(
                    CourseOfferingTeacher.course_offering_id == offering_id,
                    CourseOfferingTeacher.unassigned_at.is_(None),
                )
                .order_by(CourseOfferingTeacher.role)
                .limit(1)
            )
        ).first()
        components = (
            list(
                (
                    await session.scalars(
                        select(AssessmentComponent)
                        .where(
                            AssessmentComponent.assessment_scheme_id
                            == offering.assessment_scheme_id
                        )
                        .order_by(AssessmentComponent.sort_order)
                    )
                ).all()
            )
            if offering.assessment_scheme_id
            else []
        )
        sources[offering_id] = _LineSource(
            course=course,
            teacher_name=f"{teacher.first_name} {teacher.last_name}" if teacher else None,
            components=components,
        )
    return sources


async def _build_card(
    session: AsyncSession,
    *,
    pupil: uuid.UUID,
    period: AcademicPeriod,
    batch: ReportCardBatch,
    class_size: int,
    results: list[CourseResult],
    sources: dict[uuid.UUID, _LineSource],
    stats: dict[uuid.UUID, _Stats],
    term: builder.TermAggregate,
    semester: builder.SemesterAggregate | None,
    ranking: Ranking,
) -> None:
    """One card, rebuilt from scratch.

    The lines are deleted and re-created rather than updated, because a
    rebuild must be able to REMOVE a subject — a pupil who dropped a course
    after the first build would otherwise keep it forever. The database
    allows that only while the card is DRAFT.
    """
    columns = {
        "class_group_id": batch.class_group_id,
        "batch_id": batch.id,
        "subjects_count": term.subjects_count,
        "total_score_sum": term.total_score_sum,
        "overall_average": term.overall_average,
        "overall_position": ranking.position,
        "position_tied": ranking.tied,
        "class_size": class_size,
        **await semester_columns(session, pupil, period, semester),
    }

    card = await session.scalar(
        select(ReportCard).where(
            ReportCard.student_id == pupil, ReportCard.academic_period_id == period.id
        )
    )
    if card is None:
        card = ReportCard(
            student_id=pupil,
            academic_period_id=period.id,
            level_id=period.level_id,
            period_type=period.period_type,
            status=ReportStatus.DRAFT,
            **columns,
        )
        session.add(card)
    else:
        for key, value in columns.items():
            setattr(card, key, value)
    await session.flush()

    # Rebuild the lines wholesale, so a dropped subject actually disappears.
    # Their components go with them by ON DELETE CASCADE.
    await session.execute(delete(ReportCardLine).where(ReportCardLine.report_card_id == card.id))

    marks = {
        (m.course_enrollment_id, m.assessment_component_id): m
        for m in (
            await session.scalars(
                select(Mark).where(Mark.course_enrollment_id.in_([r.course_enrollment_id for r in results]))
            )
        ).all()
    }

    for order, result in enumerate(results):
        source = sources[result.course_offering_id]
        stat = stats.get(result.course_offering_id)
        line = ReportCardLine(
            report_card_id=card.id,
            course_result_id=result.id,
            course_offering_id=result.course_offering_id,
            course_id=source.course.id,
            course_code=source.course.code,
            course_name=source.course.name,
            teacher_name=source.teacher_name,
            credit_hours=result.credit_hours,
            total_score=result.total_score,
            grade_label=result.grade_label,
            grade_point=result.grade_point,
            quality_points=result.quality_points,
            is_pass=result.is_pass,
            position=result.position,
            position_tied=result.position_tied,
            class_size=stat.size if stat else 0,
            class_average=stat.average if stat else None,
            class_highest=stat.highest if stat else None,
            teacher_remark=result.teacher_remark,
            sort_order=order,
        )
        session.add(line)
        await session.flush()

        for component in source.components:
            mark = marks.get((result.course_enrollment_id, component.id))
            raw = mark.raw_score if mark else None
            # The weighted contribution, frozen. Without it the card says 70
            # and cannot say how it got there.
            weighted = (
                round_half_up(raw / component.max_raw_score * component.weight_percent, 2)
                if raw is not None
                else None
            )
            session.add(
                ReportCardLineComponent(
                    report_card_line_id=line.id,
                    component_code=component.code,
                    component_name=component.name,
                    component_group=component.component_group,
                    weight_percent=component.weight_percent,
                    max_raw_score=component.max_raw_score,
                    raw_score=raw,
                    special_code=mark.special_code if mark else None,
                    weighted_score=weighted,
                )
            )
    await session.flush()


async def semester_columns(
    session: AsyncSession,
    pupil: uuid.UUID,
    period: AcademicPeriod,
    semester: builder.SemesterAggregate | None,
) -> dict[str, Decimal | None]:
    """Null on a TERM card: the CHECK constraints refuse anything else.

    Cumulative figures are read from earlier PUBLISHED cards rather than
    recomputed from results, because a CGPA must be the sum of what was
    actually published.
    """
    if period.period_type != PeriodType.SEMESTER or semester is None:
        return dict.fromkeys(
            (
                "semester_credits_attempted",
                "semester_credits_earned",
                "semester_quality_points",
                "semester_gpa",
                "cumulative_credits",
                "cumulative_quality_points",
                "cgpa",
            )
        )

    prior = (
        await session.execute(
            select(ReportCard.semester_credits_attempted, ReportCard.semester_quality_points).where(
                ReportCard.student_id == pupil,
                ReportCard.period_type == PeriodType.SEMESTER,
                ReportCard.status == ReportStatus.PUBLISHED,
                ReportCard.academic_period_id != period.id,
            )
        )
    ).all()
    cumulative = builder.accumulate(
        sum((c or ZERO for c, _ in prior), ZERO),
        sum((q or ZERO for _, q in prior), ZERO),
        semester,
    )
    return {
        "semester_credits_attempted": semester.credits_attempted,
        "semester_credits_earned": semester.credits_earned,
        "semester_quality_points": semester.quality_points,
        "semester_gpa": semester.gpa,
        "cumulative_credits": cumulative.cumulative_credits,
        "cumulative_quality_points": cumulative.cumulative_quality_points,
        "cgpa": cumulative.cgpa,
    }


# ── Review, publish, sign ───────────────────────────────────────────────────


async def review_batch(
    session: AsyncSession, scope: AccessScope, batch_id: uuid.UUID, reviewed_by: uuid.UUID
) -> ReportCardBatch:
    _require_institution(scope)
    batch = await _load_batch(session, batch_id)
    if batch.status != BatchStatus.DRAFT:
        raise ProblemError("STATE_INVALID", "These report cards have already been reviewed.")
    if batch.student_count == 0:
        raise ProblemError("UNPROCESSABLE", "There are no report cards in this batch to review.")

    now = dt.datetime.now(dt.UTC)
    for card in (
        await session.scalars(
            select(ReportCard).where(
                ReportCard.batch_id == batch.id, ReportCard.status == ReportStatus.DRAFT
            )
        )
    ).all():
        card.status = ReportStatus.ADMIN_REVIEWED
        card.reviewed_by = reviewed_by
        card.reviewed_at = now
    batch.status = BatchStatus.ADMIN_REVIEWED
    batch.reviewed_by = reviewed_by
    batch.reviewed_at = now
    await session.flush()
    return batch


async def publish_batch(
    session: AsyncSession, scope: AccessScope, batch_id: uuid.UUID, published_by: uuid.UUID
) -> int:
    """The moment a parent can see it.

    REVIEW MUST HAVE HAPPENED FIRST, by someone else. The database does the
    rest: a trigger freezes each card on publication and locks the results
    behind it, so nothing here has to remember to.
    """
    _require_institution(scope)
    batch = await _load_batch(session, batch_id)
    if batch.status == BatchStatus.PUBLISHED:
        raise ProblemError("STATE_INVALID", "These report cards are already published.")
    if batch.status != BatchStatus.ADMIN_REVIEWED:
        raise ProblemError(
            "STATE_INVALID",
            "These report cards have not been reviewed yet, so they cannot be published.",
        )
    # A second pair of eyes. Publishing your own review defeats the point.
    if batch.reviewed_by == published_by:
        raise ProblemError(
            "PERMISSION_DENIED",
            "Report cards must be published by someone other than the person who reviewed them.",
        )

    now = dt.datetime.now(dt.UTC)
    cards = list(
        (
            await session.scalars(
                select(ReportCard).where(
                    ReportCard.batch_id == batch.id,
                    ReportCard.status == ReportStatus.ADMIN_REVIEWED,
                )
            )
        ).all()
    )
    for card in cards:
        card.status = ReportStatus.PUBLISHED
        card.published_by = published_by
        card.published_at = now
        # One at a time, so the freeze and lock triggers run for every card.
        await session.flush()

    batch.status = BatchStatus.PUBLISHED
    batch.published_by = published_by
    batch.published_at = now
    await session.flush()
    return len(cards)


async def sign_off(
    session: AsyncSession,
    scope: AccessScope,
    batch_id: uuid.UUID,
    body: schemas.SignOff,
    signer: uuid.UUID,
) -> None:
    _require_institution(scope)
    batch = await _load_batch(session, batch_id)
    session.add(
        ReportCardSignoff(
            report_card_batch_id=batch.id,
            signer_role=SignoffRole(body.signer_role),
            signer_user_id=signer,
            remark=body.remark,
        )
    )
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise ProblemError(
            "STATE_INVALID", "Someone has already signed these report cards in that capacity."
        ) from error


# ── Reading ─────────────────────────────────────────────────────────────────


async def list_batches(
    session: AsyncSession,
    scope: AccessScope,
    *,
    academic_period_id: uuid.UUID | None = None,
    class_group_id: uuid.UUID | None = None,
) -> list[ReportCardBatch]:
    """Existing batches, so an administrator can return to one without rebuilding it."""
    _require_institution(scope)
    stmt = select(ReportCardBatch)
    if academic_period_id:
        stmt = stmt.where(ReportCardBatch.academic_period_id == academic_period_id)
    if class_group_id:
        stmt = stmt.where(ReportCardBatch.class_group_id == class_group_id)
    rows = await session.scalars(stmt.order_by(ReportCardBatch.created_at.desc()).limit(200))
    return list(rows.all())


async def list_for_batch(
    session: AsyncSession, scope: AccessScope, batch_id: uuid.UUID
) -> list[ReportCard]:
    _require_institution(scope)
    await _load_batch(session, batch_id)
    rows = await session.scalars(
        select(ReportCard)
        .where(ReportCard.batch_id == batch_id)
        .order_by(ReportCard.overall_position.nulls_last(), ReportCard.created_at)
    )
    return list(rows.all())


async def read_as_admin(
    session: AsyncSession, scope: AccessScope, card_id: uuid.UUID
) -> schemas.ReportCardOut:
    """Administrators: any card in the institution, at any status."""
    _require_institution(scope)
    return await _card_view(session, card_id, published_only=False)


async def _own_student_id(session: AsyncSession, user_id: uuid.UUID) -> uuid.UUID | None:
    return await session.scalar(
        select(Student.id).where(Student.user_id == user_id, Student.deleted_at.is_(None))
    )


async def list_own(session: AsyncSession, scope: AccessScope) -> list[ReportCard]:
    """A student's own cards. PUBLISHED ONLY: a draft is not yet the school's position."""
    scope.require(AccessCondition.SELF, "read report cards this way")
    student_id = await _own_student_id(session, scope.user_id)
    if student_id is None:
        return []
    rows = await session.scalars(
        select(ReportCard)
        .where(ReportCard.student_id == student_id, ReportCard.status == ReportStatus.PUBLISHED)
        .order_by(ReportCard.created_at.desc())
    )
    return list(rows.all())


async def list_for_child(
    session: AsyncSession, scope: AccessScope, student_id: uuid.UUID
) -> list[ReportCard]:
    """A linked child's cards. PUBLISHED ONLY, and only a child actually linked.

    TWO INDEPENDENT CHECKS, both required (§3.5): the id must be among the
    links the dependency resolved from ACTIVE rows, AND the query filters by
    it. The check without the filter is an unscoped query; the filter without
    the check trusts a caller-supplied id.
    """
    scope.require(AccessCondition.LINKED_CHILD, "read report cards this way")
    if student_id not in scope.linked_student_ids:
        # NOT_FOUND, never FORBIDDEN: a 403 would confirm the id is a real
        # pupil, which over enough requests enumerates children.
        raise ProblemError.not_found("That pupil")
    rows = await session.scalars(
        select(ReportCard)
        .where(ReportCard.student_id == student_id, ReportCard.status == ReportStatus.PUBLISHED)
        .order_by(ReportCard.created_at.desc())
    )
    return list(rows.all())


async def read_own_card(
    session: AsyncSession, scope: AccessScope, card_id: uuid.UUID
) -> schemas.ReportCardOut:
    """One card for a parent or a student. PUBLISHED only."""
    if scope.condition is AccessCondition.LINKED_CHILD:
        allowed = set(scope.linked_student_ids)
    elif scope.condition is AccessCondition.SELF:
        own = await _own_student_id(session, scope.user_id)
        allowed = {own} if own else set()
    else:
        raise ProblemError.permission_denied("read report cards this way")

    if not allowed:
        raise ProblemError.not_found("That report card")
    card = await _card_view(session, card_id, published_only=True)
    if card.student_id not in allowed:
        raise ProblemError.not_found("That report card")
    return card


async def describe(
    session: AsyncSession, cards: list[ReportCard]
) -> list[schemas.ReportCardSummaryOut]:
    """Cards with the names of their term, year, level and class.

    Three lookups for the whole list rather than three per card.
    """
    period_ids = {c.academic_period_id for c in cards}
    group_ids = {c.class_group_id for c in cards if c.class_group_id}
    periods = {
        p.id: (p, y)
        for p, y in (
            await session.execute(
                select(AcademicPeriod, AcademicYear)
                .join(AcademicYear, AcademicYear.id == AcademicPeriod.academic_year_id)
                .where(AcademicPeriod.id.in_(period_ids))
            )
        ).all()
    }
    levels = {
        level.id: level.name
        for level in (
            await session.scalars(select(Level).where(Level.id.in_({c.level_id for c in cards})))
        ).all()
    }
    groups = {
        g.id: g.name
        for g in (await session.scalars(select(ClassGroup).where(ClassGroup.id.in_(group_ids)))).all()
    }

    described = []
    for card in cards:
        period, year = periods.get(card.academic_period_id, (None, None))
        summary = schemas.ReportCardSummaryOut.model_validate(card)
        summary.period_name = period.name if period else None
        summary.academic_year_name = year.name if year else None
        summary.level_name = levels.get(card.level_id)
        summary.class_name = groups.get(card.class_group_id) if card.class_group_id else None
        described.append(summary)
    return described


async def _card_view(
    session: AsyncSession, card_id: uuid.UUID, *, published_only: bool
) -> schemas.ReportCardOut:
    card = await session.get(ReportCard, card_id)
    # The same response whether it is missing or merely unpublished, so a
    # parent probing ids cannot learn that a draft exists.
    if card is None or (published_only and card.status != ReportStatus.PUBLISHED):
        raise ProblemError.not_found("That report card")

    student, user = (
        await session.execute(
            select(Student, User).join(User, Student.user_id == User.id).where(
                Student.id == card.student_id
            )
        )
    ).one()
    lines = list(
        (
            await session.scalars(
                select(ReportCardLine)
                .where(ReportCardLine.report_card_id == card.id)
                .order_by(ReportCardLine.sort_order)
            )
        ).all()
    )
    components = (
        await session.scalars(
            select(ReportCardLineComponent).where(
                ReportCardLineComponent.report_card_line_id.in_([line.id for line in lines])
            )
        )
    ).all()
    by_line: dict[uuid.UUID, list[ReportCardLineComponent]] = {}
    for component in components:
        by_line.setdefault(component.report_card_line_id, []).append(component)

    (summary,) = await describe(session, [card])
    return schemas.ReportCardOut(
        **summary.model_dump(),
        student=schemas.CardStudentOut(
            admission_number=student.admission_number,
            first_name=user.first_name,
            last_name=user.last_name,
        ),
        lines=[
            schemas.LineOut(
                **{
                    name: getattr(line, name)
                    for name in schemas.LineOut.model_fields
                    if name != "components"
                },
                components=[
                    schemas.LineComponentOut.model_validate(c) for c in by_line.get(line.id, [])
                ],
            )
            for line in lines
        ],
    )


# ── For parents and pupils (decision E1) ────────────────────────────────────

#: Every internal id on a card. None of them reaches a parent or a pupil.
_INTERNAL_IDS = {
    "id",
    "student_id",
    "academic_period_id",
    "level_id",
    "class_group_id",
    "batch_id",
    "reviewed_by",
    "reviewed_at",
    "published_by",
}


def public_summary(summary: schemas.ReportCardSummaryOut) -> schemas.PublicCardSummaryOut:
    return schemas.PublicCardSummaryOut(
        ref=refs.encode("rpc", summary.id),
        student_ref=refs.encode("stu", summary.student_id),
        **summary.model_dump(exclude=_INTERNAL_IDS),
    )


def public_card(card: schemas.ReportCardOut) -> schemas.PublicReportCardOut:
    return schemas.PublicReportCardOut(
        ref=refs.encode("rpc", card.id),
        student_ref=refs.encode("stu", card.student_id),
        **card.model_dump(exclude=_INTERNAL_IDS | {"lines", "student"}),
        student=card.student,
        lines=[
            schemas.PublicLineOut(**line.model_dump(exclude={"id", "course_offering_id", "course_id"}))
            for line in card.lines
        ],
    )


def card_id_from(ref: str) -> uuid.UUID:
    """A report card reference, or NOT_FOUND: a forged one is simply not a card."""
    found = refs.decode("rpc", ref)
    if found is None:
        raise ProblemError.not_found("That report card")
    return found


def student_id_from(ref: str) -> uuid.UUID:
    found = refs.decode("stu", ref)
    if found is None:
        raise ProblemError.not_found("That pupil")
    return found
