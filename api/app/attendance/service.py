"""Attendance — schema §10, 02-api-surface.md §11.

Ported from the NestJS ``AttendanceRepository``.

The first surface governed by ASSIGNED, and the scoping is the whole point: a
teacher may take the register for the classes they actually teach and for
nothing else. The offerings come from ``scope.assigned_offering_ids``, resolved
by the permission dependency from LIVE assignment rows on every request —
never from a parameter the caller supplied. Ending an assignment therefore
ends access on the next request.

An empty list yields NOTHING rather than everything, which is the failure
direction that matters: a teacher with no assignments sees no registers, not
every register in the school.

Lessons come from the published timetable (``timetable/lessons.py``): they
are dated before the list is read, so today's are there to take. "Still to
take" means a lesson from the timetable that has STARTED, or one a teacher
added, whose register is not taken; the fortnight ahead is listed, but is
not yet waiting for anyone.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.attendance import schemas
from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import CourseEnrollment, CourseOffering
from app.models.attendance import ClassSession, StudentAttendanceRecord
from app.models.enums import (
    AccessCondition,
    AttendanceMark,
    ClassSessionStatus,
    CourseEnrollmentStatus,
    OfferingStatus,
)
from app.models.identity import User
from app.models.people import Student
from app.timetable import lessons as dated

#: Enrolments whose pupils belong on a register. A dropped pupil does not
#: appear at all, rather than appearing and being marked absent every week.
_LIVE = (CourseEnrollmentStatus.REGISTERED, CourseEnrollmentStatus.COMPLETED)


def _require_assigned(scope: AccessScope, offering_id: uuid.UUID) -> None:
    """NOT_FOUND rather than FORBIDDEN.

    A 403 would confirm the lesson exists and, over enough requests, map the
    whole timetable (API §4.2.3).
    """
    if offering_id not in scope.assigned_offering_ids:
        raise ProblemError.not_found("That lesson")


async def _session_in_scope(
    session: AsyncSession, scope: AccessScope, session_id: uuid.UUID
) -> ClassSession:
    lesson = await session.get(ClassSession, session_id)
    if lesson is None:
        raise ProblemError.not_found("That lesson")
    _require_assigned(scope, lesson.course_offering_id)
    return lesson


async def list_sessions(
    session: AsyncSession,
    scope: AccessScope,
    *,
    on: dt.date | None = None,
    date_from: dt.date | None = None,
    date_to: dt.date | None = None,
    pending: bool = False,
) -> list[ClassSession]:
    """A teacher's lessons. ``pending`` is the "registers still to take" list."""
    scope.require(AccessCondition.ASSIGNED, "list lessons")
    if not scope.assigned_offering_ids:
        return []
    await dated.ensure(session)

    stmt = select(ClassSession).where(
        ClassSession.course_offering_id.in_(scope.assigned_offering_ids)
    )
    if on is not None:
        stmt = stmt.where(ClassSession.session_date == on)
    if date_from is not None:
        stmt = stmt.where(ClassSession.session_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(ClassSession.session_date <= date_to)
    if pending:
        now = dated._clock()
        today, at = now.date(), now.time().replace(tzinfo=None)
        stmt = stmt.where(
            ClassSession.attendance_submitted_at.is_(None),
            ClassSession.status != ClassSessionStatus.CANCELLED,
            # A lesson added by hand is there to be taken; one from the
            # timetable once it has started.
            ClassSession.timetable_id.is_(None)
            | (ClassSession.session_date < today)
            | ((ClassSession.session_date == today) & (ClassSession.start_time <= at)),
        )

    rows = await session.scalars(stmt.order_by(ClassSession.session_date, ClassSession.start_time))
    return list(rows.all())


async def create_session(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateSession
) -> ClassSession:
    scope.require(AccessCondition.ASSIGNED, "create a lesson")
    _require_assigned(scope, body.course_offering_id)

    offering = await session.get(CourseOffering, body.course_offering_id)
    if offering is None:
        raise ProblemError.not_found("That course offering")
    if offering.status == OfferingStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "That course offering has been cancelled.")

    lesson = ClassSession(
        course_offering_id=offering.id,
        # From the offering, never the caller.
        academic_period_id=offering.academic_period_id,
        session_date=body.session_date,
        start_time=dt.time.fromisoformat(body.start_time),
        end_time=dt.time.fromisoformat(body.end_time),
        status=ClassSessionStatus.HELD,
    )
    session.add(lesson)
    await session.flush()
    await session.refresh(lesson)
    return lesson


async def get_register(
    session: AsyncSession, scope: AccessScope, session_id: uuid.UUID
) -> tuple[ClassSession, list[dict[str, object]]]:
    """The roster for one lesson, with any marks already recorded."""
    scope.require(AccessCondition.ASSIGNED, "read a register")
    lesson = await _session_in_scope(session, scope, session_id)

    roster = await session.execute(
        select(CourseEnrollment.id, CourseEnrollment.student_id, Student, User)
        .join(Student, CourseEnrollment.student_id == Student.id)
        .join(User, Student.user_id == User.id)
        .where(
            CourseEnrollment.course_offering_id == lesson.course_offering_id,
            CourseEnrollment.status.in_(_LIVE),
            Student.deleted_at.is_(None),
        )
        .order_by(User.last_name, User.first_name)
    )
    records = await session.scalars(
        select(StudentAttendanceRecord).where(
            StudentAttendanceRecord.class_session_id == lesson.id
        )
    )
    by_student = {r.student_id: r for r in records.all()}

    entries: list[dict[str, object]] = []
    for enrollment_id, student_id, student, user in roster.all():
        existing = by_student.get(student_id)
        entries.append(
            {
                "studentId": student_id,
                "firstName": user.first_name,
                "lastName": user.last_name,
                "admissionNumber": student.admission_number,
                "courseEnrollmentId": enrollment_id,
                "status": str(existing.status) if existing else None,
                "minutesLate": existing.minutes_late if existing else None,
                "excuseNote": existing.excuse_note if existing else None,
                "version": existing.version if existing else None,
            }
        )
    return lesson, entries


async def submit_register(
    session: AsyncSession,
    scope: AccessScope,
    session_id: uuid.UUID,
    body: schemas.SubmitRegister,
    recorded_by: uuid.UUID,
) -> int:
    """Records the whole register in the request's one transaction.

    All or nothing, deliberately: a half-saved register is worse than an
    unsaved one, because the teacher cannot tell which pupils were recorded
    without reading every row back.
    """
    scope.require(AccessCondition.ASSIGNED, "take a register")
    lesson = await _session_in_scope(session, scope, session_id)

    if lesson.status == ClassSessionStatus.CANCELLED:
        raise ProblemError(
            "STATE_INVALID",
            "That lesson was cancelled, so attendance cannot be recorded for it.",
        )

    enrollments = await session.execute(
        select(CourseEnrollment.student_id, CourseEnrollment.id).where(
            CourseEnrollment.course_offering_id == lesson.course_offering_id,
            CourseEnrollment.status.in_(_LIVE),
        )
    )
    enrollment_by_student = dict(enrollments.all())

    # Refuse the whole submission if it names anyone not on the roster, rather
    # than silently dropping them — the teacher would never know.
    strangers = [m for m in body.marks if m.student_id not in enrollment_by_student]
    if strangers:
        raise ProblemError(
            "UNPROCESSABLE",
            f"{len(strangers)} pupil(s) in this register are not enrolled in this subject.",
        )

    existing = await session.scalars(
        select(StudentAttendanceRecord).where(
            StudentAttendanceRecord.class_session_id == lesson.id
        )
    )
    by_student = {r.student_id: r for r in existing.all()}

    for mark in body.marks:
        record = by_student.get(mark.student_id)
        if record is None:
            session.add(
                StudentAttendanceRecord(
                    class_session_id=lesson.id,
                    course_enrollment_id=enrollment_by_student[mark.student_id],
                    student_id=mark.student_id,
                    session_date=lesson.session_date,
                    academic_period_id=lesson.academic_period_id,
                    status=AttendanceMark(mark.status),
                    minutes_late=mark.minutes_late,
                    excuse_note=mark.excuse_note,
                    recorded_by=recorded_by,
                    updated_by=recorded_by,
                )
            )
        else:
            record.status = AttendanceMark(mark.status)
            # Cleared explicitly: a correction from LATE to PRESENT must not
            # keep the old minutes, which a CHECK would then refuse.
            record.minutes_late = mark.minutes_late
            record.excuse_note = mark.excuse_note
            record.updated_by = recorded_by
            record.version += 1

    lesson.attendance_submitted_at = dt.datetime.now(dt.UTC)
    lesson.attendance_submitted_by = recorded_by
    # Its register taken, a lesson from the timetable is one that happened.
    lesson.status = ClassSessionStatus.HELD
    await session.flush()
    return len(body.marks)


async def change_session(
    session: AsyncSession, scope: AccessScope, session_id: uuid.UUID, body: schemas.ChangeSession
) -> ClassSession:
    """Cancels a lesson that did not happen, or puts one cancelled by
    mistake back. A lesson whose register was taken did happen."""
    scope.require(AccessCondition.ASSIGNED, "cancel a lesson")
    lesson = await _session_in_scope(session, scope, session_id)
    if lesson.attendance_submitted_at is not None:
        raise ProblemError("STATE_INVALID", "Its register has been taken, so the lesson happened.")
    if body.status == "CANCELLED":
        lesson.status = ClassSessionStatus.CANCELLED
        lesson.cancellation_reason = body.cancellation_reason
    elif lesson.status is ClassSessionStatus.CANCELLED:
        # Back as it was: from the timetable, still to happen; added by hand, held.
        lesson.status = ClassSessionStatus.SCHEDULED if lesson.timetable_id else ClassSessionStatus.HELD
        lesson.cancellation_reason = None
    await session.flush()
    await session.refresh(lesson)
    return lesson
