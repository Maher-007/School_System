"""The academic and operational surface.

Ported from the NestJS ``OperationsRepository`` and the academic repositories.
Every function takes an ``AccessScope`` as its first argument, for the same
reason it did there: an unscoped read of student data should require deleting
a parameter, not merely forgetting one.

THE RECURRING JOB HERE IS TRANSLATING A CONSTRAINT INTO A SENTENCE. The
database already refuses a pupil from the wrong level, a teacher who is not
staff, a second live assignment, the same course twice at once. Each arrives
as a trigger or a partial index and would surface as a bare violation, so the
common cases are checked first and the reply names the pupil or the person.
The database check stays regardless — this layer is a better message, never
the guarantee.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.academic import schemas
from app.auth.scope import AccessScope
from app.common.problem import ProblemError
from app.models.academic import (
    AcademicPeriod,
    AcademicYear,
    ClassGroup,
    ClassGroupEnrollment,
    Course,
    CourseEnrollment,
    CourseOffering,
    CourseOfferingTeacher,
    Level,
)
from app.models.enums import (
    AcademicYearStatus,
    ClassEnrollmentStatus,
    CourseEnrollmentStatus,
    OfferingStatus,
    PeriodStatus,
    StudentStatus,
    UserStatus,
)
from app.models.identity import User
from app.models.people import StaffProfile, Student


def _unique_violation(error: IntegrityError, message: str) -> ProblemError:
    """Turns a constraint violation into a sentence, or re-raises it.

    Anything unrecognised is left alone: a guessed message on an error nobody
    anticipated is worse than the original, because it sends whoever reads it
    looking in the wrong place.
    """
    text = str(getattr(error, "orig", error))
    if "duplicate key" in text or "unique constraint" in text:
        return ProblemError("STATE_INVALID", message)
    raise error


# ── Levels ──────────────────────────────────────────────────────────────────


async def list_levels(session: AsyncSession, scope: AccessScope) -> list[Level]:
    rows = await session.scalars(select(Level).order_by(Level.sort_order, Level.code))
    return list(rows.all())


async def create_level(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateLevel
) -> Level:
    level = Level(
        code=body.code,
        name=body.name,
        period_type=body.period_type,
        periods_per_year=body.periods_per_year,
        sort_order=body.sort_order or 0,
        show_class_positions=body.period_type == "TERM",
        is_active=True,
    )
    session.add(level)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise _unique_violation(error, f"A level with the code {body.code} already exists.")
    return level


async def update_level(
    session: AsyncSession, scope: AccessScope, level_id: uuid.UUID, body: schemas.UpdateLevel
) -> Level:
    level = await session.get(Level, level_id)
    if level is None:
        raise ProblemError.not_found("That level")

    if body.name is not None:
        level.name = body.name
    if body.sort_order is not None:
        level.sort_order = body.sort_order
    await session.flush()
    return level


# ── Academic years and periods ──────────────────────────────────────────────


async def list_years(session: AsyncSession, scope: AccessScope) -> list[AcademicYear]:
    rows = await session.scalars(select(AcademicYear).order_by(AcademicYear.start_date.desc()))
    return list(rows.all())


async def create_year(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateAcademicYear
) -> AcademicYear:
    year = AcademicYear(
        name=body.name,
        start_date=body.start_date,
        end_date=body.end_date,
        status=AcademicYearStatus.PLANNING,
        is_current=False,
    )
    session.add(year)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        text = str(getattr(error, "orig", error))
        # A gist EXCLUSION constraint stops two years overlapping in date
        # range, which is a different failure from a duplicate name and
        # deserves a different sentence.
        if "exclusion" in text.lower() or "conflicting key" in text.lower():
            raise ProblemError(
                "STATE_INVALID",
                "Those dates overlap an academic year that already exists.",
            ) from error
        raise _unique_violation(error, f"An academic year named {body.name} already exists.")
    return year


async def create_period(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateAcademicPeriod
) -> AcademicPeriod:
    year = await session.get(AcademicYear, body.academic_year_id)
    if year is None:
        raise ProblemError.not_found("That academic year")

    level = await session.get(Level, body.level_id)
    if level is None:
        raise ProblemError.not_found("That level")

    if not (year.start_date <= body.start_date and body.end_date <= year.end_date):
        raise ProblemError(
            "UNPROCESSABLE",
            f"A term must fall inside its academic year ({year.start_date} to {year.end_date}).",
        )

    period = AcademicPeriod(
        academic_year_id=year.id,
        level_id=level.id,
        # DERIVED from the level, never accepted from the caller.
        period_type=level.period_type,
        kind=body.kind,
        sequence=body.sequence,
        name=body.name,
        start_date=body.start_date,
        end_date=body.end_date,
        status=PeriodStatus.PLANNED,
    )
    session.add(period)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        text = str(getattr(error, "orig", error)).lower()
        if "exclusion" in text or "conflicting key" in text:
            raise ProblemError(
                "STATE_INVALID", "Those dates overlap another term for this level."
            ) from error
        raise _unique_violation(
            error, f"This level already has a term {body.sequence} in that year."
        )
    return period


async def list_periods(
    session: AsyncSession,
    scope: AccessScope,
    *,
    academic_year_id: uuid.UUID | None = None,
    level_id: uuid.UUID | None = None,
) -> list[AcademicPeriod]:
    stmt = select(AcademicPeriod)
    if academic_year_id:
        stmt = stmt.where(AcademicPeriod.academic_year_id == academic_year_id)
    if level_id:
        stmt = stmt.where(AcademicPeriod.level_id == level_id)
    rows = await session.scalars(stmt.order_by(AcademicPeriod.start_date))
    return list(rows.all())


# ── Courses ─────────────────────────────────────────────────────────────────


async def list_courses(
    session: AsyncSession, scope: AccessScope, *, level_id: uuid.UUID | None = None
) -> list[Course]:
    stmt = select(Course).where(Course.is_active.is_(True))
    if level_id:
        stmt = stmt.where(Course.level_id == level_id)
    rows = await session.scalars(stmt.order_by(Course.code))
    return list(rows.all())


async def create_course(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateCourse
) -> Course:
    level = await session.get(Level, body.level_id)
    if level is None:
        raise ProblemError.not_found("That level")

    # Required for semester levels and forbidden for term levels, by CHECK.
    # Stated here so the reply explains the rule rather than naming it.
    if level.period_type == "SEMESTER" and body.credit_hours is None:
        raise ProblemError(
            "UNPROCESSABLE",
            "This level runs semesters, so the course needs its credit hours.",
        )
    if level.period_type == "TERM" and body.credit_hours is not None:
        raise ProblemError(
            "UNPROCESSABLE",
            "This level runs terms, which do not carry credit hours.",
        )

    course = Course(
        level_id=level.id,
        period_type=level.period_type,
        code=body.code,
        name=body.name,
        short_name=body.short_name,
        description=body.description,
        is_core=body.is_core,
        default_credit_hours=body.credit_hours,
        default_periods_per_week=body.periods_per_week,
        default_session_length=body.session_length,
        is_active=True,
    )
    session.add(course)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise _unique_violation(error, f"{body.code} already exists at that level.")
    return course


# ── Offerings ───────────────────────────────────────────────────────────────


async def create_offering(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateOffering
) -> CourseOffering:
    period = await session.get(AcademicPeriod, body.academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")

    course = await session.get(Course, body.course_id)
    if course is None:
        raise ProblemError.not_found("That course")

    if course.level_id != period.level_id:
        raise ProblemError(
            "UNPROCESSABLE", f"{course.code} belongs to a different level than that term does."
        )

    if period.status == PeriodStatus.CLOSED:
        raise ProblemError(
            "STATE_INVALID", "That term is closed, so a new subject cannot be opened in it."
        )

    credit_hours = body.credit_hours
    if credit_hours is None and period.period_type == "SEMESTER":
        credit_hours = float(course.default_credit_hours) if course.default_credit_hours else None
    if period.period_type == "SEMESTER" and credit_hours is None:
        raise ProblemError(
            "UNPROCESSABLE",
            "This level runs semesters, so the subject needs its credit hours. "
            "The course has no default to fall back on.",
        )
    if period.period_type == "TERM":
        credit_hours = None

    offering = CourseOffering(
        academic_period_id=period.id,
        # DERIVED, never accepted: these feed the composite keys that stop an
        # offering claiming another level's term.
        level_id=period.level_id,
        period_type=period.period_type,
        course_id=course.id,
        section_code=body.section_code or "A",
        display_name=body.display_name,
        periods_per_week=body.periods_per_week,
        session_length=body.session_length or 1,
        credit_hours=credit_hours,
        max_enrollment=body.max_enrollment,
        status=OfferingStatus.ACTIVE,
    )
    session.add(offering)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise _unique_violation(
            error,
            f"{course.code} already has a section {body.section_code or 'A'} in that term.",
        )
    return offering


async def list_offerings(
    session: AsyncSession,
    scope: AccessScope,
    *,
    academic_period_id: uuid.UUID | None = None,
    course_id: uuid.UUID | None = None,
) -> list[dict[str, object]]:
    stmt = select(CourseOffering)
    if academic_period_id:
        stmt = stmt.where(CourseOffering.academic_period_id == academic_period_id)
    if course_id:
        stmt = stmt.where(CourseOffering.course_id == course_id)
    rows = list((await session.scalars(stmt)).all())
    summaries = await _summarise(session, rows)
    return sorted(summaries, key=lambda s: (s["courseCode"], s["sectionCode"]))


async def get_offering(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> dict[str, object]:
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")
    return (await _summarise(session, [offering]))[0]


async def _summarise(
    session: AsyncSession, offerings: list[CourseOffering]
) -> list[dict[str, object]]:
    """Adds teachers and a head count, in two queries for the whole list."""
    ids = [o.id for o in offerings]
    if not ids:
        return []

    counts = dict(
        (
            await session.execute(
                select(CourseEnrollment.course_offering_id, func.count())
                .where(
                    CourseEnrollment.course_offering_id.in_(ids),
                    CourseEnrollment.status != CourseEnrollmentStatus.DROPPED,
                )
                .group_by(CourseEnrollment.course_offering_id)
            )
        ).all()
    )

    teachers: dict[uuid.UUID, list[dict[str, object]]] = {i: [] for i in ids}
    assigned = await session.execute(
        select(CourseOfferingTeacher, User)
        .join(User, CourseOfferingTeacher.teacher_user_id == User.id)
        .where(
            CourseOfferingTeacher.course_offering_id.in_(ids),
            CourseOfferingTeacher.unassigned_at.is_(None),
        )
        .order_by(CourseOfferingTeacher.created_at)
    )
    for assignment, user in assigned.all():
        teachers[assignment.course_offering_id].append(
            {
                "assignmentId": assignment.id,
                "teacherUserId": user.id,
                "firstName": user.first_name,
                "lastName": user.last_name,
                "role": str(assignment.role),
                "assignedAt": assignment.created_at,
            }
        )

    return [
        {
            "id": o.id,
            "academicPeriodId": o.academic_period_id,
            "levelId": o.level_id,
            "periodType": str(o.period_type),
            "courseId": o.course_id,
            "courseCode": o.course.code,
            "courseName": o.course.name,
            "sectionCode": o.section_code,
            "displayName": o.display_name,
            "periodsPerWeek": o.periods_per_week,
            "sessionLength": o.session_length,
            "creditHours": o.credit_hours,
            "maxEnrollment": o.max_enrollment,
            "status": str(o.status),
            "assessmentSchemeId": o.assessment_scheme_id,
            "gradingScaleId": o.grading_scale_id,
            "enrolled": counts.get(o.id, 0),
            "teachers": teachers[o.id],
        }
        for o in offerings
    ]


# ── Teacher assignments ─────────────────────────────────────────────────────


async def assign_teacher(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    body: schemas.AssignTeacher,
    assigned_by: uuid.UUID,
) -> uuid.UUID:
    """This is what grants ASSIGNED scope.

    From the next request the teacher can take the register and enter marks
    for this offering and nothing else.
    """
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")
    if offering.status == OfferingStatus.CANCELLED:
        raise ProblemError("STATE_INVALID", "That subject has been cancelled.")

    # A trigger enforces this too. Checked here so the reply says "not a staff
    # member" rather than surfacing a constraint name.
    staff = await session.get(StaffProfile, body.teacher_user_id)
    if staff is None:
        raise ProblemError(
            "UNPROCESSABLE",
            "That person is not a member of staff, so they cannot be given a class.",
        )
    if str(staff.employment_status) != "ACTIVE":
        raise ProblemError("UNPROCESSABLE", "That member of staff is not currently active.")

    assignment = CourseOfferingTeacher(
        course_offering_id=offering.id,
        teacher_user_id=body.teacher_user_id,
        role=body.role,
        can_enter_marks=True,
        assigned_by=assigned_by,
    )
    session.add(assignment)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        # The timetable's bookings are rebuilt for the new teacher (trigger),
        # and refuse a teacher who is already somewhere else then.
        if "timetable_no_double_booking" in str(error.orig):
            raise ProblemError(
                "SCHEDULING_CONFLICT",
                "That teacher is already teaching at a time this subject is timetabled. Move one of the lessons first.",
            ) from error
        raise _unique_violation(error, "That teacher already has this subject.")
    return assignment.id


async def unassign_teacher(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID, assignment_id: uuid.UUID
) -> None:
    """Ends the assignment rather than deleting it.

    Marking rights stop on the next request; the record of who taught what
    survives, which is the only thing that can answer a question about a mark
    entered two terms ago.
    """
    assignment = await session.scalar(
        select(CourseOfferingTeacher).where(
            CourseOfferingTeacher.id == assignment_id,
            CourseOfferingTeacher.course_offering_id == offering_id,
        )
    )
    if assignment is None:
        raise ProblemError.not_found("That assignment")
    if assignment.unassigned_at is not None:
        raise ProblemError("STATE_INVALID", "That assignment has already ended.")

    # The DATABASE's clock, not this server's: a CHECK compares it with
    # created_at, which the database stamped, and the two machines' clocks
    # need not agree to the millisecond.
    assignment.unassigned_at = func.now()
    await session.flush()


# ── Course enrolments ───────────────────────────────────────────────────────


async def enrol_students(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    body: schemas.EnrolStudents,
    registered_by: uuid.UUID,
) -> dict[str, int]:
    """All or nothing.

    A class is enrolled together, so a partial success leaves an administrator
    comparing two lists to find who was missed.
    """
    offering = await session.get(CourseOffering, offering_id)
    if offering is None:
        raise ProblemError.not_found("That subject")
    if offering.status in (OfferingStatus.CANCELLED, OfferingStatus.CLOSED):
        raise ProblemError("STATE_INVALID", "That subject is no longer open for enrolment.")

    students = list(
        (
            await session.scalars(
                select(Student).where(
                    Student.id.in_(body.student_ids), Student.deleted_at.is_(None)
                )
            )
        ).all()
    )
    if len(students) != len(body.student_ids):
        missing = len(body.student_ids) - len(students)
        raise ProblemError("UNPROCESSABLE", f"{missing} of those pupils could not be found.")

    # A trigger checks this too. Named here because "Kofi is an SHS pupil and
    # this is a JHS subject" is actionable and a constraint violation is not.
    wrong_level = [s for s in students if s.current_level_id != offering.level_id]
    if wrong_level:
        names = ", ".join(s.admission_number for s in wrong_level)
        verb = "is" if len(wrong_level) == 1 else "are"
        raise ProblemError(
            "UNPROCESSABLE", f"{names} {verb} at a different level from this subject."
        )

    inactive = [s for s in students if s.status != StudentStatus.ACTIVE]
    if inactive:
        names = ", ".join(s.admission_number for s in inactive)
        verb = "is" if len(inactive) == 1 else "are"
        raise ProblemError("UNPROCESSABLE", f"{names} {verb} not an active pupil.")

    existing = list(
        (
            await session.scalars(
                select(CourseEnrollment).where(
                    CourseEnrollment.course_offering_id == offering_id,
                    CourseEnrollment.student_id.in_(body.student_ids),
                )
            )
        ).all()
    )
    live = {e.student_id for e in existing if e.status != CourseEnrollmentStatus.DROPPED}
    to_enrol = [sid for sid in body.student_ids if sid not in live]

    if not to_enrol:
        return {"enrolled": 0, "alreadyEnrolled": len(live)}

    if offering.max_enrollment is not None:
        current = await session.scalar(
            select(func.count())
            .select_from(CourseEnrollment)
            .where(
                CourseEnrollment.course_offering_id == offering_id,
                CourseEnrollment.status != CourseEnrollmentStatus.DROPPED,
            )
        )
        after = (current or 0) + len(to_enrol)
        if after > offering.max_enrollment:
            raise ProblemError(
                "UNPROCESSABLE",
                f"That would put {after} pupils in a subject capped at {offering.max_enrollment}.",
            )

    dropped = {e.student_id: e for e in existing if e.status == CourseEnrollmentStatus.DROPPED}

    for student_id in to_enrol:
        # Re-registering the SAME section is an update, not a second row:
        # UNIQUE (student_id, course_offering_id) is unconditional.
        if student_id in dropped:
            row = dropped[student_id]
            row.status = CourseEnrollmentStatus.REGISTERED
            row.dropped_at = None
            row.drop_reason = None
            continue

        session.add(
            CourseEnrollment(
                student_id=student_id,
                course_offering_id=offering.id,
                academic_period_id=offering.academic_period_id,
                course_id=offering.course_id,
                status=CourseEnrollmentStatus.REGISTERED,
                attempt_number=1,
                registered_by=registered_by,
            )
        )

    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise _unique_violation(
            error, "One of those pupils is already taking this course this term."
        )

    return {"enrolled": len(to_enrol), "alreadyEnrolled": len(live)}


async def list_offering_pupils(
    session: AsyncSession, scope: AccessScope, offering_id: uuid.UUID
) -> list[dict[str, object]]:
    """Who takes this subject now. Dropped enrolments are history, not listed."""
    if await session.get(CourseOffering, offering_id) is None:
        raise ProblemError.not_found("That subject")
    rows = await session.execute(
        select(CourseEnrollment, Student, User)
        .join(Student, CourseEnrollment.student_id == Student.id)
        .join(User, Student.user_id == User.id)
        .where(
            CourseEnrollment.course_offering_id == offering_id,
            CourseEnrollment.status != CourseEnrollmentStatus.DROPPED,
        )
        .order_by(User.last_name, User.first_name)
    )
    return [
        {
            "studentId": student.id,
            "admissionNumber": student.admission_number,
            "firstName": user.first_name,
            "lastName": user.last_name,
            "status": str(enrollment.status),
            "registeredAt": enrollment.created_at,
        }
        for enrollment, student, user in rows.all()
    ]


async def drop_enrollment(
    session: AsyncSession,
    scope: AccessScope,
    offering_id: uuid.UUID,
    student_id: uuid.UUID,
    body: schemas.DropEnrollment,
) -> None:
    """The row stays, with a reason.

    Deleting it would take the attendance and marks recorded against it — and
    those are what a dispute is settled from.
    """
    enrollment = await session.scalar(
        select(CourseEnrollment).where(
            CourseEnrollment.course_offering_id == offering_id,
            CourseEnrollment.student_id == student_id,
        )
    )
    if enrollment is None:
        raise ProblemError.not_found("That enrolment")
    if enrollment.status == CourseEnrollmentStatus.DROPPED:
        raise ProblemError("STATE_INVALID", "That pupil has already been dropped.")

    enrollment.status = CourseEnrollmentStatus.DROPPED
    enrollment.dropped_at = dt.datetime.now(dt.UTC)
    enrollment.drop_reason = body.reason
    await session.flush()


# ── Class membership ────────────────────────────────────────────────────────


async def add_to_class(
    session: AsyncSession,
    scope: AccessScope,
    class_group_id: uuid.UUID,
    body: schemas.AddToClass,
    created_by: uuid.UUID,
) -> dict[str, int]:
    """A partial unique index allows only ONE ACTIVE class per pupil per year.

    Moving a pupil therefore means ending the old membership in the same
    transaction, which is what makes this a transfer rather than two
    conflicting truths.
    """
    class_group = await session.get(ClassGroup, class_group_id)
    if class_group is None:
        raise ProblemError.not_found("That class")

    students = list(
        (
            await session.scalars(
                select(Student).where(
                    Student.id.in_(body.student_ids), Student.deleted_at.is_(None)
                )
            )
        ).all()
    )
    if len(students) != len(body.student_ids):
        raise ProblemError("UNPROCESSABLE", "One or more of those pupils was not found.")

    wrong_level = [s for s in students if s.current_level_id != class_group.level_id]
    if wrong_level:
        names = ", ".join(s.admission_number for s in wrong_level)
        verb = "is" if len(wrong_level) == 1 else "are"
        raise ProblemError(
            "UNPROCESSABLE", f"{names} {verb} at a different level from this class."
        )

    start_date = body.start_date or dt.date.today()
    added = 0
    transferred = 0

    for student in students:
        current = await session.scalar(
            select(ClassGroupEnrollment).where(
                ClassGroupEnrollment.student_id == student.id,
                ClassGroupEnrollment.academic_year_id == class_group.academic_year_id,
                ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
            )
        )
        if current is not None and current.class_group_id == class_group_id:
            continue

        if current is not None:
            current.status = ClassEnrollmentStatus.TRANSFERRED
            current.end_date = start_date
            transferred += 1
            # Flushed before the replacement so the partial unique index never
            # sees two ACTIVE rows for the same pupil and year.
            await session.flush()
        else:
            added += 1

        session.add(
            ClassGroupEnrollment(
                student_id=student.id,
                class_group_id=class_group_id,
                academic_year_id=class_group.academic_year_id,
                status=ClassEnrollmentStatus.ACTIVE,
                start_date=start_date,
                created_by=created_by,
            )
        )
        await session.flush()

    return {"added": added, "transferred": transferred}


async def list_class_members(
    session: AsyncSession, scope: AccessScope, class_group_id: uuid.UUID
) -> list[dict[str, object]]:
    rows = await session.execute(
        select(ClassGroupEnrollment, Student, User)
        .join(Student, ClassGroupEnrollment.student_id == Student.id)
        .join(User, Student.user_id == User.id)
        .where(
            ClassGroupEnrollment.class_group_id == class_group_id,
            ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
        )
        .order_by(User.last_name, User.first_name)
    )
    return [
        {
            "studentId": str(student.id),
            "admissionNumber": student.admission_number,
            "firstName": user.first_name,
            "lastName": user.last_name,
            "startDate": enrollment.start_date.isoformat(),
        }
        for enrollment, student, user in rows.all()
    ]


# ── Students ────────────────────────────────────────────────────────────────


async def list_students(
    session: AsyncSession,
    scope: AccessScope,
    *,
    level_id: uuid.UUID | None = None,
    class_group_id: uuid.UUID | None = None,
    status: str | None = None,
    search: str | None = None,
    limit: int = 50,
) -> list[dict[str, object]]:
    stmt = (
        select(Student, User)
        .join(User, Student.user_id == User.id)
        .where(Student.deleted_at.is_(None))
    )
    if level_id:
        stmt = stmt.where(Student.current_level_id == level_id)
    if status:
        stmt = stmt.where(Student.status == status)
    if class_group_id:
        stmt = stmt.where(
            Student.id.in_(
                select(ClassGroupEnrollment.student_id).where(
                    ClassGroupEnrollment.class_group_id == class_group_id,
                    ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
                )
            )
        )
    if search:
        # The caller's text is matched LITERALLY. Unescaped, "%" and "_" are
        # wildcards, so a search for "_" matched every pupil and "%a%b%c%"
        # turned one request into a costly pattern scan.
        literal = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{literal}%"
        stmt = stmt.where(
            Student.admission_number.ilike(pattern, escape="\\")
            | User.first_name.ilike(pattern, escape="\\")
            | User.last_name.ilike(pattern, escape="\\")
        )

    rows = await session.execute(stmt.order_by(Student.admission_number).limit(limit))
    return [
        {
            "id": str(student.id),
            "admissionNumber": student.admission_number,
            "firstName": user.first_name,
            "lastName": user.last_name,
            "status": str(student.status),
            "currentLevelId": str(student.current_level_id),
            "admissionDate": student.admission_date.isoformat(),
        }
        for student, user in rows.all()
    ]


async def get_student(
    session: AsyncSession, scope: AccessScope, student_id: uuid.UUID
) -> dict[str, object]:
    row = (
        await session.execute(
            select(Student, User)
            .join(User, Student.user_id == User.id)
            .where(Student.id == student_id, Student.deleted_at.is_(None))
        )
    ).first()
    if row is None:
        raise ProblemError.not_found("That pupil")

    student, user = row
    # Welfare notes are deliberately absent: they sit behind
    # students.welfare.read, which is a separate permission for a reason, and
    # a convenient join is how that separation gets lost.
    return {
        "id": str(student.id),
        "admissionNumber": student.admission_number,
        "firstName": user.first_name,
        "middleName": user.middle_name,
        "lastName": user.last_name,
        "dateOfBirth": user.date_of_birth.isoformat() if user.date_of_birth else None,
        "gender": str(user.gender) if user.gender else None,
        "status": str(student.status),
        "boardingStatus": str(student.boarding_status),
        "currentLevelId": str(student.current_level_id),
        "admissionDate": student.admission_date.isoformat(),
        "exitDate": student.exit_date.isoformat() if student.exit_date else None,
        "homeAddress": student.home_address,
        "previousSchool": student.previous_school,
    }


async def create_student(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateStudent
) -> dict[str, object]:
    """Creates the user account in the same transaction.

    A student row without a user is unreachable — no name, no login, nothing
    to link a guardian to — so the two are never created separately. The
    account starts INVITED with no password: an admission is a record that
    somebody joined the school, not a decision that they may sign in yet.
    """
    level = await session.get(Level, body.current_level_id)
    if level is None:
        raise ProblemError.not_found("That level")

    user = User(
        first_name=body.first_name,
        middle_name=body.middle_name,
        last_name=body.last_name,
        date_of_birth=body.date_of_birth,
        gender=body.gender,
        # The admission number doubles as the login identifier, satisfying the
        # "at least one identifier" CHECK without inventing a phone number for
        # a child who may not have one.
        username=body.admission_number.lower(),
        status=UserStatus.INVITED,
    )
    session.add(user)
    await session.flush()

    student = Student(
        user_id=user.id,
        admission_number=body.admission_number,
        current_level_id=level.id,
        admission_date=body.admission_date,
        status=StudentStatus.ACTIVE,
        boarding_status=body.boarding_status or "DAY",
        home_address=body.home_address,
        previous_school=body.previous_school,
    )
    session.add(student)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise _unique_violation(
            error, f"Admission number {body.admission_number} is already in use."
        )

    return {
        "id": str(student.id),
        "admissionNumber": student.admission_number,
        "status": str(student.status),
        "firstName": user.first_name,
        "lastName": user.last_name,
    }


async def update_student(
    session: AsyncSession,
    scope: AccessScope,
    student_id: uuid.UUID,
    body: schemas.UpdateStudent,
) -> dict[str, object]:
    student = await session.scalar(
        select(Student).where(Student.id == student_id, Student.deleted_at.is_(None))
    )
    if student is None:
        raise ProblemError.not_found("That pupil")

    if body.current_level_id is not None:
        student.current_level_id = body.current_level_id
    if body.boarding_status is not None:
        student.boarding_status = body.boarding_status
    if body.home_address is not None:
        student.home_address = body.home_address
    if body.previous_school is not None:
        student.previous_school = body.previous_school
    if body.status is not None:
        student.status = body.status
    if body.exit_date is not None:
        student.exit_date = body.exit_date

    await session.flush()
    return {
        "id": str(student.id),
        "admissionNumber": student.admission_number,
        "status": str(student.status),
        "exitDate": student.exit_date.isoformat() if student.exit_date else None,
    }
