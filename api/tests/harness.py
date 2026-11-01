"""Building teaching worlds for the attendance, marks and report card tests.

``World`` records every row it creates and removes them all afterwards in
foreign-key order. Several of these tables are protected by triggers that are
doing their job — mark history is append-only, a published card is frozen, a
used grading scale cannot lose its bands — so teardown disables the specific
trigger for the one statement that needs it, as the Node harness did. That is
test teardown, never something the application does.

Rows are written directly rather than through the API. Each test then drives
the endpoint it is ABOUT over HTTP, which keeps a failure pointing at the
thing under test rather than at a setup step three modules away.
"""

from __future__ import annotations

import datetime as dt
import decimal
import random
import uuid
from dataclasses import dataclass, field

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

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
    YearGroup,
)
from app.models.attendance import ClassSession, StudentAttendanceRecord
from app.models.calendar import CalendarEvent, PublicHolidayOccurrence
from app.models.enums import (
    AcademicYearStatus,
    BoardingStatus,
    ClassEnrollmentStatus,
    ComponentGroup,
    ConfigStatus,
    CourseEnrollmentStatus,
    EmploymentStatus,
    GradingScaleType,
    GuardianLinkMethod,
    GuardianLinkStatus,
    GuardianRelationship,
    OfferingStatus,
    OfferingTeacherRole,
    PeriodKind,
    PeriodStatus,
    PeriodType,
    RoomType,
    StaffType,
    StudentStatus,
    UserStatus,
)
from app.models.finance import (
    AccountAdjustment,
    FeeAccount,
    FeeItem,
    InstalmentPlanTemplate,
    Invoice,
    InvoiceInstalment,
    InvoiceLine,
    InvoiceLineDiscount,
    LedgerEntry,
    Payment,
    PaymentAllocation,
    PaymentTransaction,
    PaymentTransactionEvent,
    Refund,
    StudentDiscountAward,
    WebhookEvent,
)
from app.models.identity import User
from app.models.timetable import (
    BellSchedule,
    CourseOfferingAudience,
    Room,
    TeacherUnavailability,
    Timetable,
    TimetableEntry,
    TimetableGenerationRun,
    TimetableVersion,
)
from app.models.people import StaffProfile, Student, StudentGuardian
from app.models.reports import (
    ReportCard,
    ReportCardBatch,
    ReportCardLine,
    ReportCardLineComponent,
    ReportCardRevision,
    ReportCardSignoff,
)
from app.models.results import (
    AssessmentComponent,
    AssessmentScheme,
    CourseResult,
    GradeAmendment,
    GradingScale,
    GradingScaleBand,
    Mark,
)

#: Far enough in the future that no other suite's years overlap. A gist
#: exclusion constraint refuses overlapping academic years.
YEAR_RANGE = (3500, 3999)

#: A WASSCE-shaped scale: A1 at 80 down to F9 at 0. The band at 0 is required
#: — the database refuses to activate a scale without one.
WASSCE_BANDS = [
    (80, "A1", "Excellent", True),
    (70, "B2", "Very good", True),
    (65, "B3", "Good", True),
    (60, "C4", "Credit", True),
    (55, "C5", "Credit", True),
    (50, "C6", "Credit", True),
    (45, "D7", "Pass", True),
    (40, "E8", "Pass", True),
    (0, "F9", "Fail", False),
]


def tag() -> str:
    return str(uuid.uuid4().int)[:6]


@dataclass
class Teaching:
    level_id: uuid.UUID
    period_type: PeriodType
    academic_year_id: uuid.UUID
    academic_period_id: uuid.UUID
    course_id: uuid.UUID
    offering_id: uuid.UUID
    year_start: int


@dataclass
class Marking:
    grading_scale_id: uuid.UUID
    assessment_scheme_id: uuid.UUID
    component_ids: dict[str, uuid.UUID]


@dataclass
class World:
    db: AsyncSession
    levels: list[uuid.UUID] = field(default_factory=list)
    years: list[uuid.UUID] = field(default_factory=list)
    periods: list[uuid.UUID] = field(default_factory=list)
    courses: list[uuid.UUID] = field(default_factory=list)
    offerings: list[uuid.UUID] = field(default_factory=list)
    year_groups: list[uuid.UUID] = field(default_factory=list)
    class_groups: list[uuid.UUID] = field(default_factory=list)
    students: list[uuid.UUID] = field(default_factory=list)
    student_users: list[uuid.UUID] = field(default_factory=list)
    staff: list[uuid.UUID] = field(default_factory=list)
    schemes: list[uuid.UUID] = field(default_factory=list)
    scales: list[uuid.UUID] = field(default_factory=list)
    rooms: list[uuid.UUID] = field(default_factory=list)
    #: Calendar years its terms fall in, whose holidays are worked out as
    #: soon as anything asks for the days with no lessons.
    holiday_years: list[int] = field(default_factory=list)

    # ── Structure ────────────────────────────────────────────────────────────

    async def level(self, period_type: PeriodType = PeriodType.TERM) -> uuid.UUID:
        """A fresh level per world, so no two tests share a roster."""
        level = Level(
            code=f"PYW-{tag()}",
            name="Harness level",
            period_type=period_type,
            periods_per_year=3 if period_type is PeriodType.TERM else 2,
        )
        self.db.add(level)
        await self.db.commit()
        self.levels.append(level.id)
        return level.id

    async def _free_year(self) -> int:
        taken = {
            int(name[:4])
            for name in (await self.db.scalars(select(AcademicYear.name))).all()
            if name[:4].isdigit()
        }
        free = [y for y in range(*YEAR_RANGE) if y not in taken and y + 1 not in taken]
        return random.choice(free)

    async def teaching(self, level_id: uuid.UUID, *, code: str = "SUBJ") -> Teaching:
        """A year, a term, a course and an offering on that level, ready to teach."""
        level = await self.db.get(Level, level_id)
        assert level is not None
        start = await self._free_year()

        year = AcademicYear(
            name=f"{start}/{start + 1}",
            start_date=dt.date(start, 9, 1),
            end_date=dt.date(start + 1, 7, 31),
            status=AcademicYearStatus.PLANNING,
        )
        self.db.add(year)
        await self.db.flush()
        self.years.append(year.id)
        self.holiday_years += [start, start + 1]

        semester = level.period_type is PeriodType.SEMESTER
        period = AcademicPeriod(
            academic_year_id=year.id,
            level_id=level.id,
            period_type=level.period_type,
            kind=PeriodKind.REGULAR,
            sequence=1,
            name="Semester 1" if semester else "Term 1",
            start_date=dt.date(start, 9, 1),
            end_date=dt.date(start, 12, 15),
            status=PeriodStatus.OPEN,
        )
        self.db.add(period)
        await self.db.flush()
        self.periods.append(period.id)

        course = await self.course(level_id, code=code)
        offering = await self.offering(period.id, course)
        await self.db.commit()
        return Teaching(
            level_id=level.id,
            period_type=level.period_type,
            academic_year_id=year.id,
            academic_period_id=period.id,
            course_id=course,
            offering_id=offering,
            year_start=start,
        )

    async def course(self, level_id: uuid.UUID, *, code: str = "SUBJ") -> uuid.UUID:
        level = await self.db.get(Level, level_id)
        assert level is not None
        semester = level.period_type is PeriodType.SEMESTER
        course = Course(
            level_id=level.id,
            period_type=level.period_type,
            code=f"{code}-{tag()}",
            name=f"{code.title()} subject",
            default_periods_per_week=5,
            default_session_length=1,
            default_credit_hours=decimal.Decimal("3.0") if semester else None,
        )
        self.db.add(course)
        await self.db.flush()
        self.courses.append(course.id)
        return course.id

    async def offering(
        self, period_id: uuid.UUID, course_id: uuid.UUID, *, credit_hours: str | None = None
    ) -> uuid.UUID:
        period = await self.db.get(AcademicPeriod, period_id)
        assert period is not None
        semester = period.period_type is PeriodType.SEMESTER
        offering = CourseOffering(
            academic_period_id=period.id,
            level_id=period.level_id,
            period_type=period.period_type,
            course_id=course_id,
            periods_per_week=5,
            credit_hours=decimal.Decimal(credit_hours or "3.0") if semester else None,
            status=OfferingStatus.ACTIVE,
        )
        self.db.add(offering)
        await self.db.flush()
        self.offerings.append(offering.id)
        await self.db.commit()
        return offering.id

    async def room(self, *, capacity: int = 40, room_type: RoomType = RoomType.CLASSROOM, shared: bool = False) -> uuid.UUID:
        room = Room(
            code=f"R-{tag()}", name="Room", room_type=room_type, capacity=capacity, is_shared_space=shared,
            features=[], is_active=True,
        )
        self.db.add(room)
        await self.db.commit()
        self.rooms.append(room.id)
        return room.id

    async def audience(self, offering_id: uuid.UUID, class_group_id: uuid.UUID) -> None:
        """Says which class an offering is for: what the timetable checks clashes on."""
        self.db.add(CourseOfferingAudience(course_offering_id=offering_id, class_group_id=class_group_id))
        await self.db.commit()

    # ── People ───────────────────────────────────────────────────────────────

    async def make_staff(self, user_id: uuid.UUID) -> None:
        self.db.add(
            StaffProfile(
                user_id=user_id,
                staff_number=f"PYW-{tag()}",
                staff_type=StaffType.TEACHING,
                job_title="Teacher",
                employment_status=EmploymentStatus.ACTIVE,
            )
        )
        await self.db.commit()
        self.staff.append(user_id)

    async def assign(self, offering_id: uuid.UUID, teacher_id: uuid.UUID) -> uuid.UUID:
        row = CourseOfferingTeacher(
            course_offering_id=offering_id,
            teacher_user_id=teacher_id,
            role=OfferingTeacherRole.LEAD,
            assigned_by=teacher_id,
        )
        self.db.add(row)
        await self.db.commit()
        return row.id

    async def unassign(self, assignment_id: uuid.UUID) -> None:
        await self.db.execute(
            update(CourseOfferingTeacher)
            .where(CourseOfferingTeacher.id == assignment_id)
            # The database's clock, as the service uses: see unassign_teacher.
            .values(unassigned_at=func.now())
        )
        await self.db.commit()

    async def student(
        self,
        level_id: uuid.UUID,
        first_name: str,
        *,
        last_name: str = "Mensah",
        user_id: uuid.UUID | None = None,
    ) -> uuid.UUID:
        """A pupil. Pass ``user_id`` to hang the record off an account that can sign in."""
        if user_id is None:
            user = User(
                first_name=first_name,
                last_name=last_name,
                username=f"pyw-{tag()}-{uuid.uuid4().hex[:6]}",
                status=UserStatus.INVITED,
            )
            self.db.add(user)
            await self.db.flush()
            user_id = user.id
            self.student_users.append(user_id)

        student = Student(
            user_id=user_id,
            admission_number=f"PYW-{tag()}-{uuid.uuid4().hex[:4].upper()}",
            current_level_id=level_id,
            admission_date=dt.date(2026, 9, 1),
            status=StudentStatus.ACTIVE,
            boarding_status=BoardingStatus.DAY,
        )
        self.db.add(student)
        await self.db.commit()
        self.students.append(student.id)
        return student.id

    async def enrol(
        self, student_id: uuid.UUID, t: Teaching, *, offering_id: uuid.UUID | None = None
    ) -> uuid.UUID:
        offering = await self.db.get(CourseOffering, offering_id or t.offering_id)
        student = await self.db.get(Student, student_id)
        assert offering is not None and student is not None
        row = CourseEnrollment(
            student_id=student_id,
            course_offering_id=offering.id,
            academic_period_id=offering.academic_period_id,
            course_id=offering.course_id,
            status=CourseEnrollmentStatus.REGISTERED,
            # Any real user satisfies the foreign key; who registered the
            # pupil is not what these tests are about.
            registered_by=student.user_id,
        )
        self.db.add(row)
        await self.db.commit()
        return row.id

    async def link_guardian(self, guardian_user_id: uuid.UUID, student_id: uuid.UUID) -> None:
        self.db.add(
            StudentGuardian(
                student_id=student_id,
                guardian_user_id=guardian_user_id,
                relationship_type=GuardianRelationship.MOTHER,
                status=GuardianLinkStatus.ACTIVE,
                linked_via=GuardianLinkMethod.ADMIN_CREATED,
                approved_at=dt.datetime.now(dt.UTC),
            )
        )
        await self.db.commit()

    async def year_group(self, level_id: uuid.UUID, *, ordinal: int = 1) -> uuid.UUID:
        group = YearGroup(
            level_id=level_id, ordinal=ordinal, code=f"PYW-Y-{tag()}", name=f"Year {ordinal}"
        )
        self.db.add(group)
        await self.db.commit()
        self.year_groups.append(group.id)
        return group.id

    async def class_group(self, t: Teaching, *, name: str = "1A") -> uuid.UUID:
        # Classes of one level share its year group, as 1A and 1B do.
        year_group_id = await self.db.scalar(
            select(YearGroup.id).where(YearGroup.level_id == t.level_id, YearGroup.id.in_(self.year_groups))
        ) or await self.year_group(t.level_id)
        group = ClassGroup(
            academic_year_id=t.academic_year_id,
            level_id=t.level_id,
            year_group_id=year_group_id,
            code=f"PYW-{name}-{tag()}",
            name=name,
        )
        self.db.add(group)
        await self.db.commit()
        self.class_groups.append(group.id)
        return group.id

    async def add_to_class(self, class_group_id: uuid.UUID, student_id: uuid.UUID, t: Teaching):
        student = await self.db.get(Student, student_id)
        assert student is not None
        self.db.add(
            ClassGroupEnrollment(
                student_id=student_id,
                class_group_id=class_group_id,
                academic_year_id=t.academic_year_id,
                status=ClassEnrollmentStatus.ACTIVE,
                start_date=dt.date(t.year_start, 9, 1),
                created_by=student.user_id,
            )
        )
        await self.db.commit()

    # ── Marking configuration ────────────────────────────────────────────────

    async def grading_scale(
        self,
        created_by: uuid.UUID,
        *,
        scale_type: GradingScaleType = GradingScaleType.GRADE_BANDS,
        level_id: uuid.UUID | None = None,
        score_decimals: int = 0,
    ) -> uuid.UUID:
        scale = GradingScale(
            name=f"Harness scale {tag()}",
            level_id=level_id,
            scale_type=scale_type,
            pass_mark=decimal.Decimal("40"),
            score_decimals=score_decimals,
            status=ConfigStatus.DRAFT,
            created_by=created_by,
        )
        self.db.add(scale)
        await self.db.flush()
        self.scales.append(scale.id)

        points = [4.0, 3.5, 3.0, 2.5, 2.0, 1.5, 1.0, 0.5, 0.0]
        for index, (minimum, label, meaning, passes) in enumerate(WASSCE_BANDS):
            self.db.add(
                GradingScaleBand(
                    grading_scale_id=scale.id,
                    scale_type=scale_type,
                    min_score=decimal.Decimal(minimum),
                    grade_label=label,
                    grade_point=(
                        decimal.Decimal(str(points[index]))
                        if scale_type is GradingScaleType.GRADE_POINTS
                        else None
                    ),
                    interpretation=meaning,
                    is_pass=passes,
                    sort_order=index,
                )
            )
        await self.db.flush()
        scale.status = ConfigStatus.ACTIVE
        await self.db.commit()
        return scale.id

    async def retire_scale(self, scale_id: uuid.UUID) -> None:
        await self.db.execute(
            update(GradingScale)
            .where(GradingScale.id == scale_id)
            .values(status=ConfigStatus.RETIRED)
        )
        await self.db.commit()

    async def scheme(
        self, components: list[tuple[str, ComponentGroup, int, int]] | None = None
    ) -> tuple[uuid.UUID, dict[str, uuid.UUID]]:
        """A marking scheme. Components are (code, group, weight %, out of)."""
        components = components or [
            ("CA", ComponentGroup.CONTINUOUS_ASSESSMENT, 30, 30),
            ("EXAM", ComponentGroup.EXAMINATION, 70, 100),
        ]
        scheme = AssessmentScheme(name=f"Harness scheme {tag()}", status=ConfigStatus.DRAFT)
        self.db.add(scheme)
        await self.db.flush()
        self.schemes.append(scheme.id)

        ids: dict[str, uuid.UUID] = {}
        for index, (code, group, weight, out_of) in enumerate(components):
            component = AssessmentComponent(
                assessment_scheme_id=scheme.id,
                code=code,
                name=code.title(),
                component_group=group,
                weight_percent=decimal.Decimal(weight),
                max_raw_score=decimal.Decimal(out_of),
                sort_order=index,
            )
            self.db.add(component)
            await self.db.flush()
            ids[code] = component.id
        scheme.status = ConfigStatus.ACTIVE
        await self.db.commit()
        return scheme.id, ids

    async def marking(self, t: Teaching, created_by: uuid.UUID, **scale_options) -> Marking:
        """A scale and a scheme, attached to the teaching fixture's offering."""
        scale_id = await self.grading_scale(created_by, **scale_options)
        scheme_id, components = await self.scheme()
        await self.attach(t.offering_id, scheme_id, scale_id)
        return Marking(scale_id, scheme_id, components)

    async def attach(
        self, offering_id: uuid.UUID, scheme_id: uuid.UUID, scale_id: uuid.UUID
    ) -> None:
        await self.db.execute(
            update(CourseOffering)
            .where(CourseOffering.id == offering_id)
            .values(assessment_scheme_id=scheme_id, grading_scale_id=scale_id)
        )
        await self.db.commit()

    # ── Teardown ─────────────────────────────────────────────────────────────

    async def _with_trigger_off(self, table: str, trigger: str, statement) -> None:
        await self.db.execute(text(f"ALTER TABLE {table} DISABLE TRIGGER {trigger}"))
        await self.db.execute(statement)
        await self.db.execute(text(f"ALTER TABLE {table} ENABLE TRIGGER {trigger}"))

    async def cleanup(self) -> None:
        db = self.db
        await db.rollback()

        # Fees point at pupils and terms. The ledger, payments and allocations
        # refuse deletes (by design), so their triggers are off for this only.
        if self.students or self.levels:
            account_ids = list(
                (await db.scalars(select(FeeAccount.id).where(FeeAccount.student_id.in_(self.students)))).all()
            )
            # Discounts on issued lines and the awards they quote refuse
            # deletes too; they go first, before the lines they belong to.
            # USER: the deferred total check as well, or its queued events
            # would stop the trigger being switched back on.
            await self._with_trigger_off(
                "invoice_line_discounts", "USER",
                delete(InvoiceLineDiscount).where(
                    InvoiceLineDiscount.student_discount_award_id.in_(
                        select(StudentDiscountAward.id).where(StudentDiscountAward.student_id.in_(self.students))
                    )
                ),
            )
            await self._with_trigger_off(
                "student_discount_awards", "student_discount_awards_rules",
                delete(StudentDiscountAward).where(StudentDiscountAward.student_id.in_(self.students)),
            )
            if account_ids:
                for table, trigger, model, column in (
                    # By bill: allocations from payments and from credits alike.
                    ("payment_allocations", "payment_allocations_no_delete", PaymentAllocation, PaymentAllocation.invoice_id.in_(select(Invoice.id).where(Invoice.fee_account_id.in_(account_ids)))),
                    ("ledger_entries", "ledger_entries_append_only", LedgerEntry, LedgerEntry.fee_account_id.in_(account_ids)),
                    ("refunds", "refunds_rules", Refund, Refund.fee_account_id.in_(account_ids)),
                    ("account_adjustments", "account_adjustments_rules", AccountAdjustment, AccountAdjustment.fee_account_id.in_(account_ids)),
                    ("payments", "payments_are_records", Payment, Payment.fee_account_id.in_(account_ids)),
                    ("invoice_lines", "invoice_lines_only_while_draft", InvoiceLine, InvoiceLine.invoice_id.in_(select(Invoice.id).where(Invoice.fee_account_id.in_(account_ids)))),
                ):
                    await self._with_trigger_off(table, trigger, delete(model).where(column))
                # Online payments: their events, the webhooks that named them, then
                # the transactions (after the payments, which point at them).
                transactions = select(PaymentTransaction.id).where(PaymentTransaction.fee_account_id.in_(account_ids))
                references = select(PaymentTransaction.reference).where(PaymentTransaction.fee_account_id.in_(account_ids))
                await self._with_trigger_off(
                    "payment_transaction_events", "payment_transaction_events_append_only",
                    delete(PaymentTransactionEvent).where(PaymentTransactionEvent.payment_transaction_id.in_(transactions)),
                )
                await self._with_trigger_off(
                    "webhook_events", "webhook_events_rules",
                    delete(WebhookEvent).where(WebhookEvent.payload["data"]["reference"].astext.in_(references)),
                )
                await self._with_trigger_off(
                    "payment_transactions", "payment_transactions_rules",
                    delete(PaymentTransaction).where(PaymentTransaction.fee_account_id.in_(account_ids)),
                )
                await db.execute(delete(InvoiceInstalment).where(InvoiceInstalment.invoice_id.in_(select(Invoice.id).where(Invoice.fee_account_id.in_(account_ids)))))
                await self._with_trigger_off(
                    "invoices", "invoices_frozen_once_issued", delete(Invoice).where(Invoice.fee_account_id.in_(account_ids))
                )
                await db.execute(delete(FeeAccount).where(FeeAccount.id.in_(account_ids)))
            await db.execute(delete(FeeItem).where(FeeItem.level_id.in_(self.levels)))
            await db.execute(delete(InstalmentPlanTemplate).where(InstalmentPlanTemplate.level_id.in_(self.levels)))
            await db.commit()

        # Timetables point at terms, offerings, rooms and bell schedules; the
        # bookings go with their entries. Versions are append-only, so their
        # trigger is off for this only.
        if self.periods or self.levels or self.rooms:
            timetables = select(Timetable.id).where(Timetable.academic_period_id.in_(self.periods))
            # Lessons made from them point at the timetables and their rooms.
            dated = select(ClassSession.id).where(ClassSession.timetable_id.in_(timetables))
            await db.execute(delete(StudentAttendanceRecord).where(StudentAttendanceRecord.class_session_id.in_(dated)))
            await db.execute(delete(ClassSession).where(ClassSession.timetable_id.in_(timetables)))
            await self._with_trigger_off(
                "timetable_versions", "timetable_versions_append_only",
                delete(TimetableVersion).where(TimetableVersion.timetable_id.in_(timetables)),
            )
            await db.execute(delete(TimetableEntry).where(
                TimetableEntry.timetable_id.in_(timetables) | TimetableEntry.course_offering_id.in_(self.offerings)
            ))
            # Generation runs are kept for good; their trigger is off for this only.
            await self._with_trigger_off(
                "timetable_generation_runs", "timetable_generation_runs_rules",
                delete(TimetableGenerationRun).where(TimetableGenerationRun.timetable_id.in_(timetables)),
            )
            await db.execute(delete(Timetable).where(Timetable.academic_period_id.in_(self.periods)))
            await db.execute(delete(BellSchedule).where(BellSchedule.level_id.in_(self.levels)))
            await db.execute(delete(CourseOfferingAudience).where(
                CourseOfferingAudience.course_offering_id.in_(self.offerings) | CourseOfferingAudience.class_group_id.in_(self.class_groups)
            ))
            await db.execute(update(CourseOffering).where(CourseOffering.id.in_(self.offerings)).values(preferred_room_id=None))
            await db.execute(delete(TeacherUnavailability).where(TeacherUnavailability.teacher_user_id.in_(self.staff)))
            await db.execute(delete(Room).where(Room.id.in_(self.rooms)))
            await db.commit()

        # Amendments point at results, cards and mark history, and card
        # revisions at cards: both go before anything they name. Both are
        # protected by triggers, switched off here for teardown only.
        results = select(CourseResult.id).where(CourseResult.course_offering_id.in_(self.offerings))
        amendments = list(
            (await db.scalars(select(GradeAmendment.id).where(GradeAmendment.course_result_id.in_(results)))).all()
        )
        if amendments:
            await self._with_trigger_off(
                "mark_revisions",
                "mark_revisions_append_only",
                text("DELETE FROM mark_revisions WHERE grade_amendment_id = ANY(:ids)").bindparams(ids=amendments),
            )
            await self._with_trigger_off(
                "grade_amendments",
                "grade_amendments_transitions",
                delete(GradeAmendment).where(GradeAmendment.id.in_(amendments)),
            )
        await self._with_trigger_off(
            "report_card_revisions",
            "report_card_revisions_append_only",
            delete(ReportCardRevision).where(
                ReportCardRevision.report_card_id.in_(
                    select(ReportCard.id).where(
                        ReportCard.academic_period_id.in_(self.periods)
                        | ReportCard.student_id.in_(self.students)
                    )
                )
            ),
        )

        # Report cards hang off everything else, so they go first.
        cards = list(
            (
                await db.scalars(
                    select(ReportCard.id).where(
                        ReportCard.academic_period_id.in_(self.periods)
                        | ReportCard.student_id.in_(self.students)
                    )
                )
            ).all()
        )
        batches = list(
            (
                await db.scalars(
                    select(ReportCardBatch.id).where(
                        ReportCardBatch.academic_period_id.in_(self.periods)
                    )
                )
            ).all()
        )
        if cards or batches:
            await self._with_trigger_off(
                "report_card_signoffs",
                "report_card_signoffs_append_only",
                delete(ReportCardSignoff).where(
                    ReportCardSignoff.report_card_batch_id.in_(batches)
                    | ReportCardSignoff.report_card_id.in_(cards)
                ),
            )
            lines = select(ReportCardLine.id).where(ReportCardLine.report_card_id.in_(cards))
            await db.execute(
                delete(ReportCardLineComponent).where(
                    ReportCardLineComponent.report_card_line_id.in_(lines)
                )
            )
            await self._with_trigger_off(
                "report_card_lines",
                "report_card_lines_draft_only",
                delete(ReportCardLine).where(ReportCardLine.report_card_id.in_(cards)),
            )
            await db.execute(delete(ReportCard).where(ReportCard.id.in_(cards)))
            await db.execute(delete(ReportCardBatch).where(ReportCardBatch.id.in_(batches)))

        marks = select(Mark.id).where(Mark.course_offering_id.in_(self.offerings))
        await self._with_trigger_off(
            "mark_revisions",
            "mark_revisions_append_only",
            text("DELETE FROM mark_revisions WHERE mark_id = ANY(:ids)").bindparams(
                ids=list((await db.scalars(marks)).all())
            ),
        )
        await db.execute(
            delete(CourseResult).where(CourseResult.course_offering_id.in_(self.offerings))
        )
        await db.execute(delete(Mark).where(Mark.course_offering_id.in_(self.offerings)))

        sessions = select(ClassSession.id).where(
            ClassSession.course_offering_id.in_(self.offerings)
        )
        await db.execute(
            delete(StudentAttendanceRecord).where(
                StudentAttendanceRecord.class_session_id.in_(sessions)
            )
        )
        await db.execute(
            delete(ClassSession).where(ClassSession.course_offering_id.in_(self.offerings))
        )
        await db.execute(
            delete(CourseEnrollment).where(CourseEnrollment.course_offering_id.in_(self.offerings))
        )
        await db.execute(
            delete(CourseOfferingTeacher).where(
                CourseOfferingTeacher.course_offering_id.in_(self.offerings)
            )
        )
        await db.execute(delete(CourseOffering).where(CourseOffering.id.in_(self.offerings)))

        # A RETIRED, unlocked scheme is not held to the weights-sum rule, so its
        # components can go. Same for a retired scale and its bands.
        await db.execute(
            update(AssessmentScheme)
            .where(AssessmentScheme.id.in_(self.schemes))
            .values(locked_at=None, status=ConfigStatus.RETIRED)
        )
        await db.execute(
            delete(AssessmentComponent).where(
                AssessmentComponent.assessment_scheme_id.in_(self.schemes)
            )
        )
        await db.execute(delete(AssessmentScheme).where(AssessmentScheme.id.in_(self.schemes)))
        await db.execute(
            update(GradingScale)
            .where(GradingScale.id.in_(self.scales))
            .values(status=ConfigStatus.RETIRED, supersedes_id=None)
        )
        await db.execute(
            delete(GradingScaleBand).where(GradingScaleBand.grading_scale_id.in_(self.scales))
        )
        await db.execute(delete(GradingScale).where(GradingScale.id.in_(self.scales)))

        # By level as well as by id: a test may create classes over the API.
        groups = select(ClassGroup.id).where(
            ClassGroup.id.in_(self.class_groups) | ClassGroup.level_id.in_(self.levels)
        )
        await db.execute(
            delete(ClassGroupEnrollment).where(
                ClassGroupEnrollment.class_group_id.in_(groups)
                | ClassGroupEnrollment.student_id.in_(self.students)
            )
        )
        await db.execute(
            delete(ClassGroup).where(
                ClassGroup.id.in_(self.class_groups) | ClassGroup.level_id.in_(self.levels)
            )
        )
        # By level as well, for the same reason as classes.
        await db.execute(
            delete(YearGroup).where(
                YearGroup.id.in_(self.year_groups) | YearGroup.level_id.in_(self.levels)
            )
        )
        # Events on its levels and terms, and the holidays of its years.
        await db.execute(delete(CalendarEvent).where(
            CalendarEvent.level_id.in_(self.levels) | CalendarEvent.academic_period_id.in_(self.periods)
        ))
        await db.execute(delete(PublicHolidayOccurrence).where(PublicHolidayOccurrence.year.in_(self.holiday_years)))
        await db.execute(delete(Course).where(Course.id.in_(self.courses)))
        await db.execute(delete(AcademicPeriod).where(AcademicPeriod.id.in_(self.periods)))
        await db.execute(delete(AcademicYear).where(AcademicYear.id.in_(self.years)))

        await db.execute(delete(StudentGuardian).where(StudentGuardian.student_id.in_(self.students)))
        await db.execute(delete(Student).where(Student.id.in_(self.students)))
        await db.execute(delete(User).where(User.id.in_(self.student_users)))
        await db.execute(delete(StaffProfile).where(StaffProfile.user_id.in_(self.staff)))
        await db.execute(delete(Level).where(Level.id.in_(self.levels)))
        await db.commit()
