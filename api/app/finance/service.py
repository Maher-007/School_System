"""Fees, bills, the ledger and offline payments — schema §19, API §20, stages 1 to 3b.

Who may do what is decided by the routes; this module keeps the books:

* BILLS are planned from the price list against each pupil (class, year
  group, boarding, new or not), shown as a dry run, saved as DRAFTs, and
  then ISSUED, which numbers them, freezes them (trigger) and posts one
  INVOICE_CHARGE debit per line to the pupil's ledger, at its full price,
  followed by a DISCOUNT_CREDIT for each approved award's part of it.
  An instalment plan splits the bill into dated parts.
* PAYMENTS recorded at the bursary credit the ledger once (unique index) and
  are then allocated to the oldest unpaid instalments. Whatever is left is
  credit, used up by the next bill as soon as it is issued.
* VOIDING releases the invoice's allocations (the money becomes credit),
  and posts INVOICE_VOID credits reversing what each charge still came to
  after its discounts. Nothing is deleted.
* DISCOUNTS are schemes (what they are worth) given to a pupil as awards,
  asked for by one person and approved by another (A31). They stack per
  line, capped at the line (A30).
* REFUNDS, CREDITS and WRITE-OFFS are two-person too. A refund is a REFUND
  debit and the payment then pays for less; an approved credit or write-off
  pays bills the way money does. A bounced cheque is REVERSED: the payment
  stays on record and pays for nothing.

The database numbers ledger entries, keeps balances and chains hashes; it
recomputes what every invoice has been paid. Nothing here can make those
disagree, and the reconciliation report proves they do not.
"""

from __future__ import annotations

import datetime as dt
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy import case, delete, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.academic.structure import _today
from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.finance import schemas
from app.finance.gateway import GatewayError, PaymentGateway
from app.models.academic import AcademicPeriod, AcademicYear, ClassGroup, ClassGroupEnrollment
from app.models.enums import (
    AccessCondition,
    AdjustmentType,
    ApprovalStatus,
    AwardStatus,
    CalcMethod,
    ClassEnrollmentStatus,
    DiscountKind,
    FeeFrequency,
    InvoiceStatus,
    InvoiceType,
    LedgerDirection,
    LedgerEntryType,
    PaymentSource,
    PaymentStatus,
    RefundStatus,
    StudentStatus,
    TxnStatus,
)
from app.models.finance import (
    AccountAdjustment,
    DiscountScheme,
    DiscountSchemeCategory,
    FeeAccount,
    FeeCategory,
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
    Refund,
    StudentDiscountAward,
)
from app.models.identity import User
from app.models.people import Student

CURRENCY = "GHS"


def _cedis(minor: int) -> str:
    """For messages: 150050 is "GH₵ 1,500.50", in whole numbers throughout."""
    return f"GH₵ {minor // 100:,}.{minor % 100:02d}"


def _require_any(scope: AccessScope, action: str) -> None:
    scope.require(AccessCondition.ANY_IN_SCOPE, action)


async def _number(session: AsyncSession, kind: str, year: int) -> str:
    """INV-2026-000001: gap-free, the counter locked until this transaction ends."""
    prefix = {"INVOICE": "INV", "RECEIPT": "RCT", "REFUND": "RFD", "ADJUSTMENT": "ADJ"}[kind]
    return await session.scalar(
        text("SELECT next_document_number(:key, :prefix)"),
        {"key": f"{kind}:{year}", "prefix": f"{prefix}-{year}-"},
    )


async def account_for(session: AsyncSession, student_id: uuid.UUID) -> FeeAccount:
    """The pupil's account, opened on first use."""
    await session.execute(
        insert(FeeAccount)
        .values(student_id=student_id, currency=CURRENCY, status="ACTIVE", updated_at=func.now())
        .on_conflict_do_nothing(index_elements=["student_id"])
    )
    account = await session.scalar(select(FeeAccount).where(FeeAccount.student_id == student_id))
    assert account is not None
    return account


async def _post(
    session: AsyncSession,
    account: FeeAccount,
    entry_type: LedgerEntryType,
    amount: int,
    description: str,
    *,
    by: uuid.UUID | None,
    invoice_id: uuid.UUID | None = None,
    invoice_line_id: uuid.UUID | None = None,
    payment_id: uuid.UUID | None = None,
    refund_id: uuid.UUID | None = None,
    adjustment_id: uuid.UUID | None = None,
    reverses: uuid.UUID | None = None,
) -> LedgerEntry:
    """One ledger entry. The trigger numbers it, balances it and chains its hash."""
    debit = entry_type in (
        LedgerEntryType.INVOICE_CHARGE,
        LedgerEntryType.REFUND,
        LedgerEntryType.PAYMENT_REVERSAL,
        LedgerEntryType.ADJUSTMENT_DEBIT,
    )
    entry = LedgerEntry(
        fee_account_id=account.id,
        entry_type=entry_type,
        direction=LedgerDirection.DEBIT if debit else LedgerDirection.CREDIT,
        amount_minor=amount,
        currency=account.currency,
        invoice_id=invoice_id,
        invoice_line_id=invoice_line_id,
        payment_id=payment_id,
        refund_id=refund_id,
        adjustment_id=adjustment_id,
        reverses_entry_id=reverses,
        description=description,
        effective_date=_today(),
        created_by=by,
    )
    session.add(entry)
    await session.flush()
    return entry


# ── Categories and items ────────────────────────────────────────────────────


async def list_categories(session: AsyncSession, scope: AccessScope) -> list[FeeCategory]:
    _require_any(scope, "see fee categories")
    rows = await session.scalars(select(FeeCategory).order_by(FeeCategory.sort_order, FeeCategory.name))
    return list(rows.all())


async def create_category(session: AsyncSession, scope: AccessScope, body: schemas.CreateCategory) -> FeeCategory:
    _require_any(scope, "add fee categories")
    category = FeeCategory(code=body.code, name=body.name.strip(), description=body.description, is_system=False, sort_order=200)
    session.add(category)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        raise ProblemError("STATE_INVALID", f"There is already a category {body.code}.") from error
    return category


async def list_items(
    session: AsyncSession, scope: AccessScope, *, academic_period_id: uuid.UUID | None, include_inactive: bool
) -> list[FeeItem]:
    _require_any(scope, "see the price list")
    stmt = select(FeeItem)
    if academic_period_id:
        period = await session.get(AcademicPeriod, academic_period_id)
        if period is None:
            raise ProblemError.not_found("That term")
        stmt = stmt.where(
            (FeeItem.academic_period_id.is_(None) | (FeeItem.academic_period_id == period.id)),
            (FeeItem.academic_year_id.is_(None) | (FeeItem.academic_year_id == period.academic_year_id)),
            (FeeItem.level_id.is_(None) | (FeeItem.level_id == period.level_id)),
        )
    if not include_inactive:
        stmt = stmt.where(FeeItem.is_active.is_(True))
    rows = await session.scalars(stmt.order_by(FeeItem.name))
    return list(rows.all())


async def create_item(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateFeeItem, created_by: uuid.UUID
) -> FeeItem:
    _require_any(scope, "add to the price list")
    if await session.get(FeeCategory, body.fee_category_id) is None:
        raise ProblemError.not_found("That fee category")
    item = FeeItem(
        fee_category_id=body.fee_category_id,
        name=body.name.strip(),
        description=body.description,
        amount_minor=body.amount_minor,
        currency=CURRENCY,
        frequency=FeeFrequency(body.frequency),
        academic_year_id=body.academic_year_id,
        academic_period_id=body.academic_period_id,
        level_id=body.level_id,
        year_group_id=body.year_group_id,
        class_group_id=body.class_group_id,
        boarding_applicability=body.boarding_applicability,
        new_students_only=body.new_students_only,
        is_mandatory=body.is_mandatory,
        is_active=True,
        created_by=created_by,
    )
    session.add(item)
    await session.flush()
    return item


async def update_item(
    session: AsyncSession, scope: AccessScope, item_id: uuid.UUID, body: schemas.UpdateFeeItem
) -> FeeItem:
    _require_any(scope, "change the price list")
    item = await session.get(FeeItem, item_id)
    if item is None:
        raise ProblemError.not_found("That fee")
    for name in body.model_fields_set:
        value = getattr(body, name)
        setattr(item, name, value.strip() if isinstance(value, str) else value)
    try:
        await session.flush()
    except Exception as error:  # the trigger's refusal, worded
        await session.rollback()
        if "on issued bills" in str(error):
            raise ProblemError(
                "STATE_INVALID",
                "This fee is on issued bills, so its amount cannot change. Make a new fee with the new amount.",
            ) from error
        raise
    return item


# ── Planning bills ──────────────────────────────────────────────────────────


@dataclass
class _Pupil:
    student: Student
    user: User
    class_group: ClassGroup


@dataclass
class _Award:
    award: StudentDiscountAward
    scheme: DiscountScheme
    #: Fee categories it covers; empty for all of them.
    categories: set[uuid.UUID]


@dataclass
class _Line:
    item: FeeItem
    category: FeeCategory
    #: (award, scheme name, amount) for each award that took something off.
    discounts: list[tuple[StudentDiscountAward, str, int]] = field(default_factory=list)

    @property
    def charged(self) -> bool:
        # Optional items wait for a parent to opt in (A29), so carry no discount.
        return self.item.is_mandatory

    @property
    def discount(self) -> int:
        return sum(amount for _, _, amount in self.discounts)

    @property
    def room(self) -> int:
        """What is left to take off. However many awards stack, never below nothing."""
        return self.item.amount_minor - self.discount


@dataclass
class _Plan:
    pupil: _Pupil
    lines: list[_Line] = field(default_factory=list)

    @property
    def subtotal(self) -> int:
        return sum(line.item.amount_minor for line in self.lines if line.charged)

    @property
    def discount(self) -> int:
        return sum(line.discount for line in self.lines)

    @property
    def total(self) -> int:
        return self.subtotal - self.discount


async def _plan(
    session: AsyncSession, period: AcademicPeriod, class_group_id: uuid.UUID | None
) -> tuple[list[_Plan], list[schemas.SkippedPupil]]:
    year = await session.get(AcademicYear, period.academic_year_id)
    assert year is not None

    stmt = (
        select(Student, User, ClassGroup)
        .join(User, User.id == Student.user_id)
        .join(ClassGroupEnrollment, ClassGroupEnrollment.student_id == Student.id)
        .join(ClassGroup, ClassGroup.id == ClassGroupEnrollment.class_group_id)
        .where(
            ClassGroupEnrollment.academic_year_id == year.id,
            ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
            ClassGroup.level_id == period.level_id,
            Student.status == StudentStatus.ACTIVE,
            Student.deleted_at.is_(None),
        )
        .order_by(ClassGroup.name, User.last_name, User.first_name)
    )
    if class_group_id:
        stmt = stmt.where(ClassGroup.id == class_group_id)
    pupils = [_Pupil(s, u, c) for s, u, c in (await session.execute(stmt)).all()]

    items = list(
        (
            await session.execute(
                select(FeeItem, FeeCategory)
                .join(FeeCategory, FeeCategory.id == FeeItem.fee_category_id)
                .where(
                    FeeItem.is_active.is_(True),
                    FeeItem.academic_period_id.is_(None) | (FeeItem.academic_period_id == period.id),
                    FeeItem.academic_year_id.is_(None) | (FeeItem.academic_year_id == year.id),
                    FeeItem.level_id.is_(None) | (FeeItem.level_id == period.level_id),
                )
                .order_by(FeeCategory.sort_order, FeeItem.name)
            )
        ).all()
    )

    ids = [p.student.id for p in pupils]
    # Already billed for the term (an issued, unvoided PERIOD invoice): skipped.
    billed = set(
        (
            await session.scalars(
                select(Invoice.student_id).where(
                    Invoice.student_id.in_(ids),
                    Invoice.academic_period_id == period.id,
                    Invoice.invoice_type == InvoiceType.PERIOD,
                    Invoice.status.not_in([InvoiceStatus.DRAFT, InvoiceStatus.VOID]),
                )
            )
        ).all()
    )
    # Yearly and one-off fees already on a live bill, so they are not billed twice.
    earlier = (
        await session.execute(
            select(Invoice.student_id, InvoiceLine.fee_item_id, AcademicPeriod.academic_year_id)
            .join(InvoiceLine, InvoiceLine.invoice_id == Invoice.id)
            .join(AcademicPeriod, AcademicPeriod.id == Invoice.academic_period_id, isouter=True)
            .where(
                Invoice.student_id.in_(ids),
                Invoice.status.not_in([InvoiceStatus.DRAFT, InvoiceStatus.VOID]),
                InvoiceLine.fee_item_id.is_not(None),
            )
        )
    ).all()
    ever = {(s, i) for s, i, _ in earlier}
    this_year = {(s, i) for s, i, y in earlier if y == year.id}

    awards = await _awards_for(session, ids, period)
    plans, skipped = [], []
    for pupil in pupils:
        name = f"{pupil.user.first_name} {pupil.user.last_name}"
        if pupil.student.id in billed:
            skipped.append(schemas.SkippedPupil(student_id=pupil.student.id, student_name=name, reason="Already billed for this term"))
            continue
        plan = _Plan(pupil)
        for item, category in items:
            if _applies(item, pupil, year, ever, this_year):
                plan.lines.append(_Line(item, category))
        if not plan.lines:
            skipped.append(schemas.SkippedPupil(student_id=pupil.student.id, student_name=name, reason="No fee applies"))
            continue
        _discount(plan, awards.get(pupil.student.id, []))
        plans.append(plan)
    return plans, skipped


async def _awards_for(
    session: AsyncSession, student_ids: list[uuid.UUID], period: AcademicPeriod
) -> dict[uuid.UUID, list[_Award]]:
    """Approved awards in force for the term, oldest approval first.

    "In force" is by start date, from the award's first term to its last, so
    an award runs on when a pupil moves up to a level with other terms.
    """
    if not student_ids:
        return {}
    first = aliased(AcademicPeriod)
    last = aliased(AcademicPeriod)
    rows = (
        await session.execute(
            select(StudentDiscountAward, DiscountScheme)
            .join(DiscountScheme, DiscountScheme.id == StudentDiscountAward.discount_scheme_id)
            .join(first, first.id == StudentDiscountAward.valid_from_period_id)
            .join(last, last.id == StudentDiscountAward.valid_to_period_id, isouter=True)
            .where(
                StudentDiscountAward.student_id.in_(student_ids),
                StudentDiscountAward.status == AwardStatus.APPROVED,
                first.start_date <= period.start_date,
                or_(last.id.is_(None), last.start_date >= period.start_date),
            )
            .order_by(StudentDiscountAward.approved_at, StudentDiscountAward.id)
        )
    ).all()
    covers: dict[uuid.UUID, set[uuid.UUID]] = {}
    for scheme_id, category_id in (
        await session.execute(
            select(DiscountSchemeCategory.discount_scheme_id, DiscountSchemeCategory.fee_category_id).where(
                DiscountSchemeCategory.discount_scheme_id.in_({scheme.id for _, scheme in rows})
            )
        )
    ).all():
        covers.setdefault(scheme_id, set()).add(category_id)
    found: dict[uuid.UUID, list[_Award]] = {}
    for award, scheme in rows:
        found.setdefault(award.student_id, []).append(_Award(award, scheme, covers.get(scheme.id, set())))
    return found


def _discount(plan: _Plan, awards: list[_Award]) -> None:
    """Each award in turn, line by line (A30).

    A percentage takes its share of every line it covers, up to the scheme's
    cap for the bill; a fixed amount is spread over those lines in order.
    Shares round down, never in the pupil's favour by a pesewa they were not given.
    """
    for a in awards:
        covered = [
            line for line in plan.lines
            if line.charged and (not a.categories or line.item.fee_category_id in a.categories)
        ]
        if a.scheme.calc_method == CalcMethod.PERCENT:
            share = a.award.override_percent_bp or a.scheme.percent_bp or 0
            budget = a.scheme.max_amount_minor
        else:
            share = None
            budget = a.award.override_amount_minor or a.scheme.fixed_amount_minor or 0
        for line in covered:
            amount = line.room if share is None else min(line.item.amount_minor * share // 10000, line.room)
            if budget is not None:
                amount = min(amount, budget)
                budget -= amount
            if amount > 0:
                line.discounts.append((a.award, a.scheme.name, amount))


def _applies(item: FeeItem, pupil: _Pupil, year: AcademicYear, ever: set, this_year: set) -> bool:
    student, group = pupil.student, pupil.class_group
    if item.class_group_id and item.class_group_id != group.id:
        return False
    if item.year_group_id and item.year_group_id != group.year_group_id:
        return False
    if item.programme_id and item.programme_id != student.current_programme_id:
        return False
    boarding = str(student.boarding_status)
    if str(item.boarding_applicability) == "BOARDERS" and boarding != "BOARDER":
        return False
    if str(item.boarding_applicability) == "DAY_STUDENTS" and boarding != "DAY":
        return False
    # "New" means admitted in this academic year.
    if item.new_students_only and student.admission_date < year.start_date:
        return False
    if item.frequency == FeeFrequency.PER_YEAR and (student.id, item.id) in this_year:
        return False
    if item.frequency == FeeFrequency.ONE_TIME and (student.id, item.id) in ever:
        return False
    return True


async def generate(
    session: AsyncSession, scope: AccessScope, body: schemas.GenerateBills
) -> schemas.GenerateOut:
    """A dry run shows the bills; otherwise they are saved as DRAFTs, replacing older drafts."""
    _require_any(scope, "prepare bills")
    period = await session.get(AcademicPeriod, body.academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")
    plans, skipped = await _plan(session, period, body.class_group_id)

    bills = [
        schemas.PlannedBill(
            student_id=p.pupil.student.id,
            student_name=f"{p.pupil.user.first_name} {p.pupil.user.last_name}",
            admission_number=p.pupil.student.admission_number,
            class_name=p.pupil.class_group.name,
            lines=[
                schemas.PlannedLine(
                    fee_item_id=line.item.id,
                    description=line.item.name,
                    category_name=line.category.name,
                    amount_minor=line.item.amount_minor,
                    is_mandatory=line.item.is_mandatory,
                    discount_minor=line.discount,
                    discounts=[schemas.LineDiscountOut(name=name, amount_minor=amount) for _, name, amount in line.discounts],
                )
                for line in p.lines
            ],
            subtotal_minor=p.subtotal,
            discount_minor=p.discount,
            total_minor=p.total,
        )
        for p in plans
    ]

    if not body.dry_run:
        for plan in plans:
            account = await account_for(session, plan.pupil.student.id)
            # A newer draft replaces an older one; its lines go with it (cascade).
            old = await session.scalar(
                select(Invoice).where(
                    Invoice.student_id == plan.pupil.student.id,
                    Invoice.academic_period_id == period.id,
                    Invoice.invoice_type == InvoiceType.PERIOD,
                    Invoice.status == InvoiceStatus.DRAFT,
                )
            )
            if old is not None:
                await session.delete(old)
                await session.flush()
            invoice = Invoice(
                fee_account_id=account.id,
                student_id=plan.pupil.student.id,
                academic_period_id=period.id,
                invoice_type=InvoiceType.PERIOD,
                status=InvoiceStatus.DRAFT,
                currency=CURRENCY,
                subtotal_minor=plan.subtotal,
                discount_minor=plan.discount,
                total_minor=plan.total,
            )
            session.add(invoice)
            await session.flush()
            for order, line in enumerate(plan.lines):
                row = InvoiceLine(
                    invoice_id=invoice.id,
                    fee_item_id=line.item.id,
                    fee_category_id=line.item.fee_category_id,
                    description=line.item.name,
                    quantity=1,
                    unit_amount_minor=line.item.amount_minor,
                    gross_amount_minor=line.item.amount_minor,
                    discount_minor=line.discount,
                    net_amount_minor=line.item.amount_minor - line.discount,
                    is_mandatory=line.item.is_mandatory,
                    # Optional items wait for a parent to opt in (A29).
                    is_opted_in=line.item.is_mandatory,
                    sort_order=order,
                )
                session.add(row)
                await session.flush()
                for award, _name, amount in line.discounts:
                    session.add(
                        InvoiceLineDiscount(invoice_line_id=row.id, student_discount_award_id=award.id, amount_minor=amount)
                    )
            await session.flush()

    return schemas.GenerateOut(
        dry_run=body.dry_run,
        bills=bills,
        skipped=skipped,
        total_minor=sum(b.total_minor for b in bills),
        currency=CURRENCY,
    )


async def issue(
    session: AsyncSession, scope: AccessScope, body: schemas.IssueBills, issued_by: uuid.UUID
) -> schemas.IssuedOut:
    """Numbers, freezes and charges every draft in scope, then uses any credit."""
    _require_any(scope, "issue bills")
    period = await session.get(AcademicPeriod, body.academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")
    today = _today()
    if body.due_date < today:
        raise ProblemError("UNPROCESSABLE", "The due date has already passed.")
    splits = None
    if body.instalment_plan_id:
        splits = (await _usable_plan(session, body.instalment_plan_id, period.level_id)).splits

    stmt = select(Invoice).where(
        Invoice.academic_period_id == period.id,
        Invoice.invoice_type == InvoiceType.PERIOD,
        Invoice.status == InvoiceStatus.DRAFT,
    )
    if body.class_group_id:
        members = select(ClassGroupEnrollment.student_id).where(
            ClassGroupEnrollment.class_group_id == body.class_group_id,
            ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
        )
        stmt = stmt.where(Invoice.student_id.in_(members))
    drafts = list((await session.scalars(stmt.order_by(Invoice.created_at))).all())
    if not drafts:
        raise ProblemError("STATE_INVALID", "There are no draft bills to issue. Prepare them first.")

    now = dt.datetime.now(dt.UTC)
    total = 0
    for invoice in drafts:
        parts = _split(invoice.total_minor, splits, body.due_date)
        invoice.invoice_number = await _number(session, "INVOICE", today.year)
        invoice.status = InvoiceStatus.ISSUED if invoice.total_minor > 0 else InvoiceStatus.PAID
        invoice.issue_date = today
        # The final deadline: the last part's, when there are parts.
        invoice.due_date = parts[-1][0] if parts else body.due_date
        invoice.issued_by = issued_by
        invoice.issued_at = now
        for sequence, (due, amount) in enumerate(parts, start=1):
            session.add(InvoiceInstalment(invoice_id=invoice.id, sequence=sequence, due_date=due, amount_minor=amount))
        await session.flush()

        account = await _post_bill(session, invoice, issued_by)
        total += invoice.total_minor
        await auto_allocate(session, account.id)
    return schemas.IssuedOut(issued=len(drafts), total_minor=total)


def _split(total: int, splits: list[dict] | None, first_due: dt.date) -> list[tuple[dt.date, int]]:
    """A bill's instalments: one for the whole, or a plan's parts from the first due date.

    Each part is its share rounded down and the last takes what rounding
    left, so they add up to the bill exactly. A part that rounds to nothing
    is left out.
    """
    if total <= 0:
        return []
    if not splits:
        return [(first_due, total)]
    parts, given = [], 0
    for index, split in enumerate(splits):
        due = first_due + dt.timedelta(days=int(split["dueOffsetDays"]))
        amount = total - given if index == len(splits) - 1 else total * int(split["percentBp"]) // 10000
        given += amount
        if amount > 0:
            parts.append((due, amount))
    return parts


async def _post_bill(session: AsyncSession, invoice: Invoice, by: uuid.UUID) -> FeeAccount:
    """Line by line: the full price charged, then each award's part credited back."""
    account = await session.get(FeeAccount, invoice.fee_account_id)
    assert account is not None
    discounts: dict[uuid.UUID, list[tuple[str, int]]] = {}
    for line_id, name, amount in (
        await session.execute(
            select(InvoiceLineDiscount.invoice_line_id, DiscountScheme.name, InvoiceLineDiscount.amount_minor)
            .join(InvoiceLine, InvoiceLine.id == InvoiceLineDiscount.invoice_line_id)
            .join(StudentDiscountAward, StudentDiscountAward.id == InvoiceLineDiscount.student_discount_award_id)
            .join(DiscountScheme, DiscountScheme.id == StudentDiscountAward.discount_scheme_id)
            .where(InvoiceLine.invoice_id == invoice.id)
            .order_by(InvoiceLineDiscount.created_at, InvoiceLineDiscount.id)
        )
    ).all():
        discounts.setdefault(line_id, []).append((name, amount))
    lines = (
        await session.scalars(select(InvoiceLine).where(InvoiceLine.invoice_id == invoice.id).order_by(InvoiceLine.sort_order))
    ).all()
    for line in lines:
        if line.gross_amount_minor <= 0 or not (line.is_mandatory or line.is_opted_in):
            continue
        await _post(
            session, account, LedgerEntryType.INVOICE_CHARGE, line.gross_amount_minor,
            f"{invoice.invoice_number}: {line.description}",
            by=by, invoice_id=invoice.id, invoice_line_id=line.id,
        )
        for name, amount in discounts.get(line.id, []):
            await _post(
                session, account, LedgerEntryType.DISCOUNT_CREDIT, amount,
                f"{invoice.invoice_number}: {name} on {line.description}",
                by=by, invoice_id=invoice.id, invoice_line_id=line.id,
            )
    return account


async def void(
    session: AsyncSession, scope: AccessScope, invoice_id: uuid.UUID, reason: str, voided_by: uuid.UUID
) -> schemas.InvoiceOut:
    """Releases what was paid towards it (it becomes credit), then reverses every charge."""
    _require_any(scope, "void bills")
    invoice = await session.get(Invoice, invoice_id)
    if invoice is None:
        raise ProblemError.not_found("That invoice")
    if invoice.status in (InvoiceStatus.DRAFT, InvoiceStatus.VOID):
        raise ProblemError("STATE_INVALID", "Only an issued invoice can be voided. A draft can simply be prepared again.")

    now = dt.datetime.now(dt.UTC)
    await session.execute(
        update(PaymentAllocation)
        .where(PaymentAllocation.invoice_id == invoice.id, PaymentAllocation.released_at.is_(None))
        .values(released_at=now, release_reason=f"Invoice voided: {reason.strip()}")
    )
    await session.flush()
    await session.refresh(invoice)
    invoice.status = InvoiceStatus.VOID
    invoice.voided_by = voided_by
    invoice.voided_at = now
    invoice.void_reason = reason.strip()
    await session.flush()

    account = await session.get(FeeAccount, invoice.fee_account_id)
    assert account is not None
    charges = (
        await session.scalars(
            select(LedgerEntry).where(
                LedgerEntry.invoice_id == invoice.id, LedgerEntry.entry_type == LedgerEntryType.INVOICE_CHARGE
            ).order_by(LedgerEntry.entry_number)
        )
    ).all()
    # Each charge less what its discounts already credited: what it still came to.
    discounted = dict(
        (
            await session.execute(
                select(InvoiceLineDiscount.invoice_line_id, func.sum(InvoiceLineDiscount.amount_minor))
                .join(InvoiceLine, InvoiceLine.id == InvoiceLineDiscount.invoice_line_id)
                .where(InvoiceLine.invoice_id == invoice.id)
                .group_by(InvoiceLineDiscount.invoice_line_id)
            )
        ).all()
    )
    for charge in charges:
        amount = charge.amount_minor - int(discounted.get(charge.invoice_line_id, 0))
        if amount <= 0:
            continue
        await _post(
            session, account, LedgerEntryType.INVOICE_VOID, amount,
            f"{invoice.invoice_number} voided: {reason.strip()}",
            by=voided_by, invoice_id=invoice.id, invoice_line_id=charge.invoice_line_id, reverses=charge.id,
        )
    await auto_allocate(session, account.id)
    return (await _invoice_views(session, [invoice]))[0]


async def reschedule(
    session: AsyncSession, scope: AccessScope, invoice_id: uuid.UUID, body: schemas.Reschedule
) -> schemas.InvoiceOut:
    """New instalments for a bill nothing has been paid on. What it bills does not change."""
    _require_any(scope, "change when a bill is due")
    invoice = await session.get(Invoice, invoice_id)
    if invoice is None:
        raise ProblemError.not_found("That invoice")
    paid_any = await session.scalar(select(func.count()).where(PaymentAllocation.invoice_id == invoice.id))
    if invoice.status != InvoiceStatus.ISSUED or invoice.amount_paid_minor or paid_any:
        raise ProblemError(
            "STATE_INVALID", "Only an issued bill with nothing paid on it can be given a new schedule."
        )
    if body.instalment_plan_id:
        period = await session.get(AcademicPeriod, invoice.academic_period_id) if invoice.academic_period_id else None
        template = await _usable_plan(session, body.instalment_plan_id, period.level_id if period else None)
        assert body.first_due_date is not None
        parts = _split(invoice.total_minor, template.splits, body.first_due_date)
    else:
        parts = [(i.due_date, i.amount_minor) for i in body.instalments or []]
        given = sum(amount for _, amount in parts)
        if given != invoice.total_minor:
            raise ProblemError(
                "UNPROCESSABLE",
                f"The parts come to {_cedis(given)}, not the bill's {_cedis(invoice.total_minor)}.",
            )
    if parts[0][0] < _today():
        raise ProblemError("UNPROCESSABLE", "The first part cannot be due in the past.")

    await session.execute(delete(InvoiceInstalment).where(InvoiceInstalment.invoice_id == invoice.id))
    for sequence, (due, amount) in enumerate(parts, start=1):
        session.add(InvoiceInstalment(invoice_id=invoice.id, sequence=sequence, due_date=due, amount_minor=amount))
    await session.flush()
    return (await _invoice_views(session, [invoice]))[0]


# ── Payments ────────────────────────────────────────────────────────────────


async def record_offline(
    session: AsyncSession, scope: AccessScope, body: schemas.RecordPayment, recorded_by: uuid.UUID
) -> schemas.PaymentOut:
    _require_any(scope, "record payments")
    student = await session.get(Student, body.student_id)
    if student is None or student.deleted_at is not None:
        raise ProblemError.not_found("That pupil")
    account = await account_for(session, student.id)
    paid_at = body.paid_at or dt.datetime.now(dt.UTC)
    if paid_at > dt.datetime.now(dt.UTC) + dt.timedelta(minutes=5):
        raise ProblemError("UNPROCESSABLE", "A payment cannot be dated in the future.")

    payment = Payment(
        receipt_number=await _number(session, "RECEIPT", _today().year),
        fee_account_id=account.id,
        student_id=student.id,
        payer_name=body.payer_name.strip(),
        source=PaymentSource.OFFLINE,
        method=body.method,
        channel_detail=body.channel_detail,
        amount_minor=body.amount_minor,
        currency=account.currency,
        paid_at=paid_at,
        offline_reference=(body.offline_reference or "").strip() or None,
        recorded_by=recorded_by,
        status=PaymentStatus.CONFIRMED,
        notes=body.notes,
    )
    session.add(payment)
    try:
        await session.flush()
    except IntegrityError as error:
        await session.rollback()
        if "payments_offline_reference_once" in str(error.orig):
            raise ProblemError(
                "STATE_INVALID",
                f"A {body.method.replace('_', ' ').lower()} payment with reference {body.offline_reference} "
                "has already been recorded.",
            ) from error
        raise

    await _post(
        session, account, LedgerEntryType.PAYMENT, payment.amount_minor,
        f"{payment.receipt_number}: {body.method.replace('_', ' ').lower()} from {payment.payer_name}",
        by=recorded_by, payment_id=payment.id,
    )
    await auto_allocate(session, account.id)
    return (await _payment_views(session, [payment]))[0]


#: Refunds that take money out of what a payment can pay for.
LIVE_REFUNDS = (RefundStatus.APPROVED, RefundStatus.PROCESSING, RefundStatus.COMPLETED)


@dataclass
class _Source:
    """Something that can pay a bill: a payment, or an approved credit or write-off."""

    when: dt.datetime
    free: int
    payment_id: uuid.UUID | None = None
    adjustment_id: uuid.UUID | None = None


async def _refunded(session: AsyncSession, payment_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not payment_ids:
        return {}
    rows = await session.execute(
        select(Refund.payment_id, func.sum(Refund.amount_minor))
        .where(Refund.payment_id.in_(payment_ids), Refund.status.in_(LIVE_REFUNDS))
        .group_by(Refund.payment_id)
    )
    return {payment_id: int(total) for payment_id, total in rows.all()}


async def _sources(session: AsyncSession, account_id: uuid.UUID) -> list[_Source]:
    """What is free to pay bills: each payment less its refunds and what it already
    pays for, then each approved credit likewise, in the order they came."""
    payments = list(
        (
            await session.scalars(
                select(Payment)
                .where(
                    Payment.fee_account_id == account_id,
                    Payment.status.in_([PaymentStatus.CONFIRMED, PaymentStatus.PARTIALLY_REFUNDED]),
                )
                .order_by(Payment.paid_at, Payment.created_at)
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    credits = list(
        (
            await session.scalars(
                select(AccountAdjustment)
                .where(AccountAdjustment.fee_account_id == account_id, AccountAdjustment.status == ApprovalStatus.APPROVED)
                .order_by(AccountAdjustment.approved_at)
            )
        ).all()
    )
    used = dict(
        (
            await session.execute(
                select(func.coalesce(PaymentAllocation.payment_id, PaymentAllocation.adjustment_id), func.sum(PaymentAllocation.amount_minor))
                .where(
                    or_(
                        PaymentAllocation.payment_id.in_([p.id for p in payments]),
                        PaymentAllocation.adjustment_id.in_([c.id for c in credits]),
                    ),
                    PaymentAllocation.released_at.is_(None),
                )
                .group_by(func.coalesce(PaymentAllocation.payment_id, PaymentAllocation.adjustment_id))
            )
        ).all()
    )
    refunded = await _refunded(session, [p.id for p in payments])
    sources = [
        _Source(p.paid_at, p.amount_minor - refunded.get(p.id, 0) - int(used.get(p.id, 0)), payment_id=p.id)
        for p in payments
    ] + [
        _Source(c.approved_at or c.created_at, c.amount_minor - int(used.get(c.id, 0)), adjustment_id=c.id)
        for c in credits
    ]
    return sorted((x for x in sources if x.free > 0), key=lambda x: x.when)


async def auto_allocate(session: AsyncSession, account_id: uuid.UUID, *, first: uuid.UUID | None = None) -> None:
    """What is free, to the oldest unpaid instalments; `first` (a bill) before the rest."""
    sources = await _sources(session, account_id)
    if not sources:
        return

    open_rows = (
        await session.execute(
            select(InvoiceInstalment, Invoice)
            .join(Invoice, Invoice.id == InvoiceInstalment.invoice_id)
            .where(
                Invoice.fee_account_id == account_id,
                Invoice.status.in_([InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID]),
            )
            .order_by(InvoiceInstalment.due_date, Invoice.issued_at, InvoiceInstalment.sequence)
            # Re-read: triggers change these rows behind the objects this
            # session may already hold, and stale "paid" figures would let the
            # same shortfall be filled twice.
            .execution_options(populate_existing=True)
        )
    ).all()
    if first is not None:
        open_rows = sorted(open_rows, key=lambda row: row[1].id != first)  # stable: that bill's parts first
    # What each instalment still lacks, counted here as allocations are made,
    # since the trigger's recomputation is not visible on these objects.
    lacking = {inst.id: inst.amount_minor - inst.amount_paid_minor for inst, _ in open_rows}

    for source in sources:
        for inst, invoice in open_rows:
            if source.free <= 0:
                break
            amount = min(source.free, lacking[inst.id])
            if amount <= 0:
                continue
            session.add(
                PaymentAllocation(
                    payment_id=source.payment_id,
                    adjustment_id=source.adjustment_id,
                    invoice_id=invoice.id,
                    instalment_id=inst.id,
                    amount_minor=amount,
                )
            )
            await session.flush()
            source.free -= amount
            lacking[inst.id] -= amount


async def _release(session: AsyncSession, *, reason: str, payment_id: uuid.UUID) -> None:
    """What a payment paid for becomes unpaid again (the bills' figures follow, by trigger)."""
    await session.execute(
        update(PaymentAllocation)
        .where(PaymentAllocation.payment_id == payment_id, PaymentAllocation.released_at.is_(None))
        .values(released_at=dt.datetime.now(dt.UTC), release_reason=reason)
    )
    await session.flush()


# ── Reading ─────────────────────────────────────────────────────────────────


async def _names(session: AsyncSession, student_ids: set[uuid.UUID]) -> dict[uuid.UUID, tuple[str, str]]:
    rows = await session.execute(
        select(Student.id, Student.admission_number, User.first_name, User.last_name)
        .join(User, User.id == Student.user_id)
        .where(Student.id.in_(student_ids))
    )
    return {sid: (f"{first} {last}", number) for sid, number, first, last in rows.all()}


async def _invoice_views(session: AsyncSession, invoices: list[Invoice]) -> list[schemas.InvoiceOut]:
    if not invoices:
        return []
    ids = [i.id for i in invoices]
    for invoice in invoices:
        await session.refresh(invoice)
    names = await _names(session, {i.student_id for i in invoices})
    periods = dict(
        (await session.execute(select(AcademicPeriod.id, AcademicPeriod.name).where(
            AcademicPeriod.id.in_({i.academic_period_id for i in invoices if i.academic_period_id})
        ))).all()
    )
    discounts: dict[uuid.UUID, list[schemas.LineDiscountOut]] = {}
    for line_id, name, amount in (
        await session.execute(
            select(InvoiceLineDiscount.invoice_line_id, DiscountScheme.name, InvoiceLineDiscount.amount_minor)
            .join(InvoiceLine, InvoiceLine.id == InvoiceLineDiscount.invoice_line_id)
            .join(StudentDiscountAward, StudentDiscountAward.id == InvoiceLineDiscount.student_discount_award_id)
            .join(DiscountScheme, DiscountScheme.id == StudentDiscountAward.discount_scheme_id)
            .where(InvoiceLine.invoice_id.in_(ids))
            .order_by(InvoiceLineDiscount.created_at, InvoiceLineDiscount.id)
        )
    ).all():
        discounts.setdefault(line_id, []).append(schemas.LineDiscountOut(name=name, amount_minor=amount))
    lines: dict[uuid.UUID, list] = {}
    for line, category in (
        await session.execute(
            select(InvoiceLine, FeeCategory)
            .join(FeeCategory, FeeCategory.id == InvoiceLine.fee_category_id)
            .where(InvoiceLine.invoice_id.in_(ids))
            .order_by(InvoiceLine.sort_order)
        )
    ).all():
        lines.setdefault(line.invoice_id, []).append(
            schemas.InvoiceLineOut(
                description=line.description,
                category_name=category.name,
                quantity=line.quantity,
                unit_amount_minor=line.unit_amount_minor,
                gross_amount_minor=line.gross_amount_minor,
                discount_minor=line.discount_minor,
                discounts=discounts.get(line.id, []),
                net_amount_minor=line.net_amount_minor,
                is_mandatory=line.is_mandatory,
                opted_in=line.is_mandatory or line.is_opted_in,
            )
        )
    instalments: dict[uuid.UUID, list] = {}
    late: set[uuid.UUID] = set()
    today = _today()
    for inst in (
        await session.scalars(select(InvoiceInstalment).where(InvoiceInstalment.invoice_id.in_(ids)).order_by(InvoiceInstalment.sequence))
    ).all():
        await session.refresh(inst)
        instalments.setdefault(inst.invoice_id, []).append(schemas.InstalmentOut.model_validate(inst))
        if inst.due_date < today and inst.amount_paid_minor < inst.amount_minor:
            late.add(inst.invoice_id)

    views = []
    for i in invoices:
        name, number = names.get(i.student_id, ("", ""))
        owed = i.total_minor - i.amount_paid_minor
        views.append(
            schemas.InvoiceOut(
                id=i.id,
                invoice_number=i.invoice_number,
                student_id=i.student_id,
                student_name=name,
                admission_number=number,
                period_name=periods.get(i.academic_period_id),
                status=str(i.status),
                issue_date=i.issue_date,
                due_date=i.due_date,
                # A part past its date and not paid in full.
                overdue=i.id in late and i.status in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID),
                currency=i.currency,
                subtotal_minor=i.subtotal_minor,
                discount_minor=i.discount_minor,
                total_minor=i.total_minor,
                amount_paid_minor=i.amount_paid_minor,
                balance_minor=0 if i.status == InvoiceStatus.VOID else owed,
                void_reason=i.void_reason,
                lines=lines.get(i.id, []),
                instalments=instalments.get(i.id, []),
            )
        )
    return views


async def _payment_views(session: AsyncSession, payments: list[Payment]) -> list[schemas.PaymentOut]:
    if not payments:
        return []
    ids = [p.id for p in payments]
    names = await _names(session, {p.student_id for p in payments})
    recorders = dict(
        (await session.execute(
            select(User.id, func.concat(User.first_name, " ", User.last_name)).where(
                User.id.in_({p.recorded_by for p in payments if p.recorded_by})
            )
        )).all()
    )
    allocations: dict[uuid.UUID, list] = {}
    for allocation, number in (
        await session.execute(
            select(PaymentAllocation, Invoice.invoice_number)
            .join(Invoice, Invoice.id == PaymentAllocation.invoice_id)
            .where(PaymentAllocation.payment_id.in_(ids), PaymentAllocation.released_at.is_(None))
            .order_by(PaymentAllocation.created_at)
        )
    ).all():
        allocations.setdefault(allocation.payment_id, []).append(
            schemas.AllocationOut(invoice_number=number, amount_minor=allocation.amount_minor)
        )
    balances = dict(
        (await session.execute(
            select(LedgerEntry.payment_id, LedgerEntry.balance_after_minor).where(
                LedgerEntry.payment_id.in_(ids), LedgerEntry.entry_type == LedgerEntryType.PAYMENT
            )
        )).all()
    )
    refunded = await _refunded(session, ids)
    views = []
    for p in payments:
        name, number = names.get(p.student_id, ("", ""))
        allocated = sum(a.amount_minor for a in allocations.get(p.id, []))
        views.append(
            schemas.PaymentOut(
                id=p.id,
                receipt_number=p.receipt_number,
                student_id=p.student_id,
                student_name=name,
                admission_number=number,
                payer_name=p.payer_name,
                source=str(p.source),
                method=str(p.method),
                channel_detail=p.channel_detail,
                offline_reference=p.offline_reference,
                amount_minor=p.amount_minor,
                currency=p.currency,
                paid_at=p.paid_at,
                recorded_by_name=recorders.get(p.recorded_by),
                status=str(p.status),
                allocations=allocations.get(p.id, []),
                # A reversed payment pays for nothing and is owed nothing back.
                unallocated_minor=0 if p.status == PaymentStatus.REVERSED else p.amount_minor - allocated - refunded.get(p.id, 0),
                balance_after_minor=int(balances.get(p.id, 0)),
                refunded_minor=refunded.get(p.id, 0),
                reversed_at=p.reversed_at,
                reversal_reason=p.reversal_reason,
            )
        )
    return views


async def list_invoices(
    session: AsyncSession,
    scope: AccessScope,
    *,
    academic_period_id: uuid.UUID | None,
    class_group_id: uuid.UUID | None,
    status: InvoiceStatus | None,
) -> list[schemas.InvoiceOut]:
    _require_any(scope, "see bills")
    stmt = select(Invoice)
    if academic_period_id:
        stmt = stmt.where(Invoice.academic_period_id == academic_period_id)
    if class_group_id:
        stmt = stmt.where(
            Invoice.student_id.in_(
                select(ClassGroupEnrollment.student_id).where(
                    ClassGroupEnrollment.class_group_id == class_group_id,
                    ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
                )
            )
        )
    if status:
        stmt = stmt.where(Invoice.status == status)
    rows = list((await session.scalars(stmt.order_by(Invoice.created_at).limit(500))).all())
    return await _invoice_views(session, rows)


async def _overdue(session: AsyncSession, account_id: uuid.UUID) -> int:
    value = await session.scalar(
        select(func.coalesce(func.sum(InvoiceInstalment.amount_minor - InvoiceInstalment.amount_paid_minor), 0))
        .join(Invoice, Invoice.id == InvoiceInstalment.invoice_id)
        .where(
            Invoice.fee_account_id == account_id,
            Invoice.status.in_([InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID]),
            InvoiceInstalment.due_date < _today(),
        )
    )
    return int(value or 0)


async def account(session: AsyncSession, scope: AccessScope, student_id: uuid.UUID) -> schemas.AccountOut:
    _require_any(scope, "see a pupil's fees")
    student = await session.get(Student, student_id)
    if student is None or student.deleted_at is not None:
        raise ProblemError.not_found("That pupil")
    fee_account = await account_for(session, student.id)
    await session.refresh(fee_account)
    invoices = list(
        (await session.scalars(
            select(Invoice).where(Invoice.fee_account_id == fee_account.id, Invoice.status != InvoiceStatus.DRAFT)
            .order_by(Invoice.issued_at.desc())
        )).all()
    )
    payments = list(
        (await session.scalars(select(Payment).where(Payment.fee_account_id == fee_account.id).order_by(Payment.paid_at.desc()))).all()
    )
    name, number = (await _names(session, {student.id}))[student.id]
    refunds = list(
        (await session.scalars(select(Refund).where(Refund.fee_account_id == fee_account.id).order_by(Refund.created_at.desc()))).all()
    )
    adjustments = list(
        (await session.scalars(
            select(AccountAdjustment).where(AccountAdjustment.fee_account_id == fee_account.id)
            .order_by(AccountAdjustment.created_at.desc())
        )).all()
    )
    return schemas.AccountOut(
        student_id=student.id,
        student_name=name,
        admission_number=number,
        currency=fee_account.currency,
        balance_minor=fee_account.balance_minor,
        overdue_minor=await _overdue(session, fee_account.id),
        invoices=await _invoice_views(session, invoices),
        payments=await _payment_views(session, payments),
        refunds=await _refund_views(session, refunds),
        adjustments=await _adjustment_views(session, adjustments),
    )


async def ledger(session: AsyncSession, scope: AccessScope, student_id: uuid.UUID) -> list[LedgerEntry]:
    _require_any(scope, "read a ledger")
    fee_account = await session.scalar(select(FeeAccount).where(FeeAccount.student_id == student_id))
    if fee_account is None:
        return []
    rows = await session.scalars(
        select(LedgerEntry).where(LedgerEntry.fee_account_id == fee_account.id).order_by(LedgerEntry.entry_number)
    )
    return list(rows.all())


async def for_family(session: AsyncSession, student_id: uuid.UUID) -> schemas.FeesForFamilyOut:
    """A pupil's fees for their parent or themselves: references, never ids (E1).

    The caller has already proved the pupil is theirs (the route's scope).
    """
    fee_account = await account_for(session, student_id)
    await session.refresh(fee_account)
    invoices = list(
        (await session.scalars(
            select(Invoice).where(Invoice.fee_account_id == fee_account.id, Invoice.status != InvoiceStatus.DRAFT)
            .order_by(Invoice.issued_at.desc())
        )).all()
    )
    payments = list(
        (await session.scalars(select(Payment).where(Payment.fee_account_id == fee_account.id).order_by(Payment.paid_at.desc()))).all()
    )
    name, _number = (await _names(session, {student_id}))[student_id]
    return schemas.FeesForFamilyOut(
        student_ref=refs.encode("stu", student_id),
        student_name=name,
        currency=fee_account.currency,
        balance_minor=fee_account.balance_minor,
        overdue_minor=await _overdue(session, fee_account.id),
        invoices=[
            schemas.InvoiceForFamilyOut(ref=refs.encode("inv", v.id), **v.model_dump(include=set(schemas.InvoiceForFamilyOut.model_fields) - {"ref"}))
            for v in await _invoice_views(session, invoices)
        ],
        payments=[
            schemas.ReceiptForFamilyOut(**v.model_dump(include=set(schemas.ReceiptForFamilyOut.model_fields)))
            for v in await _payment_views(session, payments)
        ],
    )


# ── Reports ─────────────────────────────────────────────────────────────────


async def collections(session: AsyncSession, scope: AccessScope, academic_period_id: uuid.UUID) -> schemas.CollectionsOut:
    """Billed, collected and outstanding for a term, class by class."""
    _require_any(scope, "read finance reports")
    period = await session.get(AcademicPeriod, academic_period_id)
    if period is None:
        raise ProblemError.not_found("That term")
    # What paid each bill: money, or approved credits and write-offs.
    paid = (
        select(
            PaymentAllocation.invoice_id,
            func.sum(case((PaymentAllocation.payment_id.is_not(None), PaymentAllocation.amount_minor), else_=0)).label("money"),
            func.sum(case((PaymentAllocation.adjustment_id.is_not(None), PaymentAllocation.amount_minor), else_=0)).label("credit"),
        )
        .where(PaymentAllocation.released_at.is_(None))
        .group_by(PaymentAllocation.invoice_id)
        .subquery()
    )
    rows = (
        await session.execute(
            select(
                ClassGroup.id,
                ClassGroup.name,
                func.count(func.distinct(Invoice.student_id)),
                func.coalesce(func.sum(Invoice.total_minor), 0),
                func.coalesce(func.sum(paid.c.money), 0),
                func.coalesce(func.sum(paid.c.credit), 0),
            )
            .select_from(Invoice)
            .join(paid, paid.c.invoice_id == Invoice.id, isouter=True)
            .join(
                ClassGroupEnrollment,
                (ClassGroupEnrollment.student_id == Invoice.student_id)
                & (ClassGroupEnrollment.academic_year_id == period.academic_year_id)
                & (ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE),
                isouter=True,
            )
            .join(ClassGroup, ClassGroup.id == ClassGroupEnrollment.class_group_id, isouter=True)
            .where(
                Invoice.academic_period_id == period.id,
                Invoice.status.not_in([InvoiceStatus.DRAFT, InvoiceStatus.VOID]),
            )
            .group_by(ClassGroup.id, ClassGroup.name)
            .order_by(ClassGroup.name)
        )
    ).all()
    out = [
        schemas.CollectionRow(
            class_group_id=gid,
            class_name=name or "No class",
            pupils=pupils,
            billed_minor=int(billed),
            collected_minor=int(money),
            adjusted_minor=int(credit),
            outstanding_minor=int(billed) - int(money) - int(credit),
        )
        for gid, name, pupils, billed, money, credit in rows
    ]
    return schemas.CollectionsOut(
        currency=CURRENCY,
        rows=out,
        billed_minor=sum(r.billed_minor for r in out),
        collected_minor=sum(r.collected_minor for r in out),
        adjusted_minor=sum(r.adjusted_minor for r in out),
        outstanding_minor=sum(r.outstanding_minor for r in out),
    )


async def defaulters(session: AsyncSession, scope: AccessScope) -> list[schemas.DefaulterOut]:
    """Everyone who owes, with unpaid instalments aged by days past due."""
    _require_any(scope, "read finance reports")
    today = _today()
    owing = list((await session.scalars(select(FeeAccount).where(FeeAccount.balance_minor > 0).order_by(FeeAccount.balance_minor.desc()))).all())
    if not owing:
        return []
    names = await _names(session, {a.student_id for a in owing})
    classes = dict(
        (await session.execute(
            select(ClassGroupEnrollment.student_id, ClassGroup.name)
            .join(ClassGroup, ClassGroup.id == ClassGroupEnrollment.class_group_id)
            .where(
                ClassGroupEnrollment.student_id.in_({a.student_id for a in owing}),
                ClassGroupEnrollment.status == ClassEnrollmentStatus.ACTIVE,
            )
        )).all()
    )
    unpaid = (
        await session.execute(
            select(Invoice.fee_account_id, InvoiceInstalment.due_date, InvoiceInstalment.amount_minor - InvoiceInstalment.amount_paid_minor)
            .join(Invoice, Invoice.id == InvoiceInstalment.invoice_id)
            .where(
                Invoice.fee_account_id.in_([a.id for a in owing]),
                Invoice.status.in_([InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID]),
                InvoiceInstalment.due_date < today,
            )
        )
    ).all()
    buckets: dict[uuid.UUID, list[int]] = {}
    for account_id, due, amount in unpaid:
        days = (today - due).days
        slot = 0 if days <= 30 else 1 if days <= 60 else 2 if days <= 90 else 3
        buckets.setdefault(account_id, [0, 0, 0, 0])[slot] += int(amount)
    out = []
    for a in owing:
        name, number = names.get(a.student_id, ("", ""))
        b = buckets.get(a.id, [0, 0, 0, 0])
        out.append(
            schemas.DefaulterOut(
                student_id=a.student_id, student_name=name, admission_number=number,
                class_name=classes.get(a.student_id), balance_minor=a.balance_minor,
                days_0_30_minor=b[0], days_31_60_minor=b[1], days_61_90_minor=b[2], days_over_90_minor=b[3],
            )
        )
    return out


async def reconcile(session: AsyncSession, scope: AccessScope) -> schemas.ReconciliationOut:
    """Every balance against its entries, and every hash chain, recomputed.

    The hash is recomputed IN THE DATABASE with the same canonical text the
    posting trigger used, so this checks the stored chain, not a second
    implementation of it.
    """
    _require_any(scope, "read finance reports")
    problems: list[str] = []
    accounts = list((await session.scalars(select(FeeAccount))).all())
    entries_checked = 0
    for fee_account in accounts:
        rows = (
            await session.execute(
                text(
                    "SELECT e.entry_number, e.direction, e.amount_minor, e.balance_after_minor, e.prev_hash, e.entry_hash, "
                    "digest(coalesce(e.prev_hash, ''::bytea) || convert_to(ledger_entry_canonical(e), 'UTF8'), 'sha256') "
                    "FROM ledger_entries e WHERE e.fee_account_id = :a ORDER BY e.entry_number"
                ),
                {"a": fee_account.id},
            )
        ).all()
        balance, previous_hash, expected_number = 0, None, 1
        for number, direction, amount, after, prev_hash, entry_hash, recomputed in rows:
            entries_checked += 1
            balance += amount if direction == "DEBIT" else -amount
            if number != expected_number:
                problems.append(f"Account {fee_account.id}: entry {number} out of sequence")
            if after != balance:
                problems.append(f"Account {fee_account.id}: entry {number} says balance {after}, entries add to {balance}")
            if prev_hash != previous_hash:
                problems.append(f"Account {fee_account.id}: entry {number} does not chain to the one before")
            if bytes(entry_hash) != bytes(recomputed):
                problems.append(f"Account {fee_account.id}: entry {number} has been altered")
            previous_hash, expected_number = entry_hash, expected_number + 1
        if balance != fee_account.balance_minor:
            problems.append(f"Account {fee_account.id}: balance {fee_account.balance_minor}, entries add to {balance}")
    return schemas.ReconciliationOut(accounts_checked=len(accounts), entries_checked=entries_checked, problems=problems)


# ── Discounts and scholarships (stage 2) ────────────────────────────────────


async def _scheme_views(session: AsyncSession, schemes: list[DiscountScheme]) -> list[schemas.DiscountSchemeOut]:
    covers: dict[uuid.UUID, list[uuid.UUID]] = {}
    for scheme_id, category_id in (
        await session.execute(
            select(DiscountSchemeCategory.discount_scheme_id, DiscountSchemeCategory.fee_category_id).where(
                DiscountSchemeCategory.discount_scheme_id.in_([s.id for s in schemes])
            )
        )
    ).all():
        covers.setdefault(scheme_id, []).append(category_id)
    return [
        schemas.DiscountSchemeOut(
            id=s.id,
            name=s.name,
            kind=str(s.kind),
            calc_method=str(s.calc_method),
            percent_bp=s.percent_bp,
            fixed_amount_minor=s.fixed_amount_minor,
            max_amount_minor=s.max_amount_minor,
            currency=s.currency,
            sponsor_name=s.sponsor_name,
            is_active=s.is_active,
            fee_category_ids=covers.get(s.id, []),
        )
        for s in schemes
    ]


async def list_schemes(session: AsyncSession, scope: AccessScope, *, include_inactive: bool) -> list[schemas.DiscountSchemeOut]:
    _require_any(scope, "see discount schemes")
    stmt = select(DiscountScheme)
    if not include_inactive:
        stmt = stmt.where(DiscountScheme.is_active.is_(True))
    return await _scheme_views(session, list((await session.scalars(stmt.order_by(DiscountScheme.name))).all()))


async def create_scheme(
    session: AsyncSession, scope: AccessScope, body: schemas.CreateDiscountScheme, created_by: uuid.UUID
) -> schemas.DiscountSchemeOut:
    _require_any(scope, "add discount schemes")
    categories = set(body.fee_category_ids)
    if categories:
        found = await session.scalar(select(func.count()).where(FeeCategory.id.in_(categories)))
        if found != len(categories):
            raise ProblemError.not_found("One of those fee categories")
    scheme = DiscountScheme(
        name=body.name.strip(),
        kind=DiscountKind(body.kind),
        calc_method=CalcMethod(body.calc_method),
        percent_bp=body.percent_bp,
        fixed_amount_minor=body.fixed_amount_minor,
        max_amount_minor=body.max_amount_minor,
        currency=CURRENCY,
        sponsor_name=(body.sponsor_name or "").strip() or None,
        requires_approval=True,
        is_active=True,
        created_by=created_by,
    )
    session.add(scheme)
    await session.flush()
    for category_id in categories:
        session.add(DiscountSchemeCategory(discount_scheme_id=scheme.id, fee_category_id=category_id))
    await session.flush()
    return (await _scheme_views(session, [scheme]))[0]


async def update_scheme(
    session: AsyncSession, scope: AccessScope, scheme_id: uuid.UUID, body: schemas.UpdateDiscountScheme
) -> schemas.DiscountSchemeOut:
    _require_any(scope, "change discount schemes")
    scheme = await session.get(DiscountScheme, scheme_id)
    if scheme is None:
        raise ProblemError.not_found("That discount scheme")
    for name in body.model_fields_set:
        value = getattr(body, name)
        setattr(scheme, name, (value.strip() or None) if isinstance(value, str) else value)
    if not scheme.name:
        raise ProblemError("UNPROCESSABLE", "A scheme needs a name.")
    await session.flush()
    return (await _scheme_views(session, [scheme]))[0]


async def _award_views(session: AsyncSession, awards: list[StudentDiscountAward]) -> list[schemas.AwardOut]:
    if not awards:
        return []
    names = await _names(session, {a.student_id for a in awards})
    schemes = {
        s.id: s
        for s in (
            await session.scalars(select(DiscountScheme).where(DiscountScheme.id.in_({a.discount_scheme_id for a in awards})))
        ).all()
    }
    period_ids = {a.valid_from_period_id for a in awards} | {a.valid_to_period_id for a in awards if a.valid_to_period_id}
    periods = dict(
        (
            await session.execute(
                select(AcademicPeriod.id, func.concat(AcademicPeriod.name, " ", AcademicYear.name))
                .join(AcademicYear, AcademicYear.id == AcademicPeriod.academic_year_id)
                .where(AcademicPeriod.id.in_(period_ids))
            )
        ).all()
    )
    people_ids = {a.requested_by for a in awards} | {
        person for a in awards for person in (a.approved_by, a.revoked_by) if person
    }
    people = dict(
        (
            await session.execute(
                select(User.id, func.concat(User.first_name, " ", User.last_name)).where(User.id.in_(people_ids))
            )
        ).all()
    )
    views = []
    for a in awards:
        scheme = schemes[a.discount_scheme_id]
        name, number = names.get(a.student_id, ("", ""))
        views.append(
            schemas.AwardOut(
                id=a.id,
                student_id=a.student_id,
                student_name=name,
                admission_number=number,
                scheme_id=scheme.id,
                scheme_name=scheme.name,
                kind=str(scheme.kind),
                calc_method=str(scheme.calc_method),
                percent_bp=(a.override_percent_bp or scheme.percent_bp) if scheme.calc_method == CalcMethod.PERCENT else None,
                amount_minor=(a.override_amount_minor or scheme.fixed_amount_minor) if scheme.calc_method == CalcMethod.FIXED else None,
                max_amount_minor=scheme.max_amount_minor,
                valid_from_period_id=a.valid_from_period_id,
                valid_from_name=periods.get(a.valid_from_period_id, ""),
                valid_to_period_id=a.valid_to_period_id,
                valid_to_name=periods.get(a.valid_to_period_id) if a.valid_to_period_id else None,
                reason=a.reason,
                status=str(a.status),
                requested_by_id=a.requested_by,
                requested_by_name=people.get(a.requested_by, "Someone"),
                requested_at=a.created_at,
                approved_by_name=people.get(a.approved_by) if a.approved_by else None,
                approved_at=a.approved_at,
                revoked_by_name=people.get(a.revoked_by) if a.revoked_by else None,
                revoked_at=a.revoked_at,
                revoke_reason=a.revoke_reason,
            )
        )
    return views


async def list_awards(
    session: AsyncSession,
    scope: AccessScope,
    *,
    status: AwardStatus | None,
    student_id: uuid.UUID | None,
) -> list[schemas.AwardOut]:
    _require_any(scope, "see discount awards")
    stmt = select(StudentDiscountAward)
    if status:
        stmt = stmt.where(StudentDiscountAward.status == status)
    if student_id:
        stmt = stmt.where(StudentDiscountAward.student_id == student_id)
    rows = list((await session.scalars(stmt.order_by(StudentDiscountAward.created_at.desc()).limit(500))).all())
    return await _award_views(session, rows)


async def request_award(
    session: AsyncSession, scope: AccessScope, body: schemas.RequestAward, requested_by: uuid.UUID
) -> schemas.AwardOut:
    _require_any(scope, "ask for discounts")
    student = await session.get(Student, body.student_id)
    if student is None or student.deleted_at is not None:
        raise ProblemError.not_found("That pupil")
    scheme = await session.get(DiscountScheme, body.discount_scheme_id)
    if scheme is None or not scheme.is_active:
        raise ProblemError.not_found("That discount scheme")
    first = await session.get(AcademicPeriod, body.valid_from_period_id)
    last = await session.get(AcademicPeriod, body.valid_to_period_id) if body.valid_to_period_id else None
    if first is None or (body.valid_to_period_id and last is None):
        raise ProblemError.not_found("That term")
    if last is not None and last.start_date < first.start_date:
        raise ProblemError("UNPROCESSABLE", "The last term cannot come before the first.")
    if body.override_percent_bp is not None and scheme.calc_method != CalcMethod.PERCENT:
        raise ProblemError("UNPROCESSABLE", "This scheme takes off a fixed amount, so give an amount, not a percentage.")
    if body.override_amount_minor is not None and scheme.calc_method != CalcMethod.FIXED:
        raise ProblemError("UNPROCESSABLE", "This scheme takes off a percentage, so give a percentage, not an amount.")
    held = await session.scalar(
        select(func.count()).where(
            StudentDiscountAward.student_id == student.id,
            StudentDiscountAward.discount_scheme_id == scheme.id,
            StudentDiscountAward.status.in_([AwardStatus.PENDING, AwardStatus.APPROVED]),
        )
    )
    if held:
        raise ProblemError(
            "STATE_INVALID", f"This pupil already has {scheme.name}, approved or waiting. Revoke that one first."
        )
    award = StudentDiscountAward(
        student_id=student.id,
        discount_scheme_id=scheme.id,
        valid_from_period_id=first.id,
        valid_to_period_id=last.id if last else None,
        override_percent_bp=body.override_percent_bp,
        override_amount_minor=body.override_amount_minor,
        reason=body.reason.strip(),
        status=AwardStatus.PENDING,
        requested_by=requested_by,
    )
    session.add(award)
    await session.flush()
    await session.refresh(award)
    return (await _award_views(session, [award]))[0]


async def approve_award(
    session: AsyncSession, scope: AccessScope, award_id: uuid.UUID, approved_by: uuid.UUID
) -> schemas.AwardOut:
    """The second person (A31). Bills prepared from now on carry it."""
    _require_any(scope, "approve discounts")
    award = await session.get(StudentDiscountAward, award_id)
    if award is None:
        raise ProblemError.not_found("That discount award")
    if award.status != AwardStatus.PENDING:
        raise ProblemError("STATE_INVALID", "That discount award has already been decided.")
    # The database refuses this too (CHECK). Said here in a sentence.
    if award.requested_by == approved_by:
        raise ProblemError("PERMISSION_DENIED", "A discount you asked for must be approved by somebody else.")
    award.status = AwardStatus.APPROVED
    award.approved_by = approved_by
    award.approved_at = dt.datetime.now(dt.UTC)
    await session.flush()
    return (await _award_views(session, [award]))[0]


async def revoke_award(
    session: AsyncSession, scope: AccessScope, award_id: uuid.UUID, reason: str, revoked_by: uuid.UUID
) -> schemas.AwardOut:
    """Turns down a waiting award, or ends an approved one. Bills already issued keep theirs."""
    _require_any(scope, "revoke discounts")
    award = await session.get(StudentDiscountAward, award_id)
    if award is None:
        raise ProblemError.not_found("That discount award")
    if award.status not in (AwardStatus.PENDING, AwardStatus.APPROVED):
        raise ProblemError("STATE_INVALID", "That discount award has already ended.")
    award.status = AwardStatus.REVOKED
    award.revoked_by = revoked_by
    award.revoked_at = dt.datetime.now(dt.UTC)
    award.revoke_reason = reason.strip()
    await session.flush()
    return (await _award_views(session, [award]))[0]


# ── Instalment plans (stage 2) ──────────────────────────────────────────────


def _plan_view(template: InstalmentPlanTemplate) -> schemas.PlanOut:
    return schemas.PlanOut(
        id=template.id,
        name=template.name,
        level_id=template.level_id,
        splits=[
            schemas.SplitOut(percent_bp=int(s["percentBp"]), due_offset_days=int(s["dueOffsetDays"]))
            for s in template.splits
        ],
        is_active=template.is_active,
    )


async def _usable_plan(
    session: AsyncSession, plan_id: uuid.UUID, level_id: uuid.UUID | None
) -> InstalmentPlanTemplate:
    template = await session.get(InstalmentPlanTemplate, plan_id)
    if template is None or not template.is_active or (template.level_id and template.level_id != level_id):
        raise ProblemError.not_found("That instalment plan")
    return template


async def list_plans(session: AsyncSession, scope: AccessScope, *, include_inactive: bool) -> list[schemas.PlanOut]:
    _require_any(scope, "see instalment plans")
    stmt = select(InstalmentPlanTemplate)
    if not include_inactive:
        stmt = stmt.where(InstalmentPlanTemplate.is_active.is_(True))
    return [_plan_view(t) for t in (await session.scalars(stmt.order_by(InstalmentPlanTemplate.name))).all()]


async def create_plan(
    session: AsyncSession, scope: AccessScope, body: schemas.CreatePlan, created_by: uuid.UUID
) -> schemas.PlanOut:
    _require_any(scope, "add instalment plans")
    template = InstalmentPlanTemplate(
        name=body.name.strip(),
        level_id=body.level_id,
        splits=[{"percentBp": s.percent_bp, "dueOffsetDays": s.due_offset_days} for s in body.splits],
        is_active=True,
        created_by=created_by,
    )
    session.add(template)
    await session.flush()
    return _plan_view(template)


async def update_plan(
    session: AsyncSession, scope: AccessScope, plan_id: uuid.UUID, body: schemas.UpdatePlan
) -> schemas.PlanOut:
    _require_any(scope, "change instalment plans")
    template = await session.get(InstalmentPlanTemplate, plan_id)
    if template is None:
        raise ProblemError.not_found("That instalment plan")
    if body.name is not None:
        template.name = body.name.strip()
    if body.is_active is not None:
        template.is_active = body.is_active
    await session.flush()
    return _plan_view(template)


# ── Refunds, credits and write-offs, reversals (stage 3a) ───────────────────


async def _people(session: AsyncSession, ids: set[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    wanted = {i for i in ids if i}
    if not wanted:
        return {}
    rows = await session.execute(
        select(User.id, func.concat(User.first_name, " ", User.last_name)).where(User.id.in_(wanted))
    )
    return dict(rows.all())


async def _account_pupils(session: AsyncSession, account_ids: set[uuid.UUID]) -> dict[uuid.UUID, tuple[uuid.UUID, str, str]]:
    """Fee account → (pupil, name, admission number)."""
    rows = (await session.execute(select(FeeAccount.id, FeeAccount.student_id).where(FeeAccount.id.in_(account_ids)))).all()
    names = await _names(session, {student for _, student in rows})
    return {account: (student, *names.get(student, ("", ""))) for account, student in rows}


async def _refund_views(session: AsyncSession, refunds: list[Refund]) -> list[schemas.RefundOut]:
    if not refunds:
        return []
    pupils = await _account_pupils(session, {r.fee_account_id for r in refunds})
    paid = {
        pid: (number, source)
        for pid, number, source in (
            await session.execute(
                select(Payment.id, Payment.receipt_number, Payment.source).where(Payment.id.in_({r.payment_id for r in refunds}))
            )
        ).all()
    }
    people = await _people(session, {x for r in refunds for x in (r.requested_by, r.approved_by, r.rejected_by)})
    views = []
    for r in refunds:
        student_id, name, number = pupils[r.fee_account_id]
        views.append(
            schemas.RefundOut(
                id=r.id,
                refund_number=r.refund_number,
                payment_id=r.payment_id,
                receipt_number=paid[r.payment_id][0],
                source=str(paid[r.payment_id][1]),
                student_id=student_id,
                student_name=name,
                admission_number=number,
                amount_minor=r.amount_minor,
                currency=r.currency,
                method=str(r.method),
                reason=r.reason,
                failure_reason=r.failure_reason,
                status=str(r.status),
                requested_by_id=r.requested_by,
                requested_by_name=people.get(r.requested_by, "Someone"),
                requested_at=r.created_at,
                approved_by_name=people.get(r.approved_by) if r.approved_by else None,
                approved_at=r.approved_at,
                rejected_by_name=people.get(r.rejected_by) if r.rejected_by else None,
                rejection_reason=r.rejection_reason,
                paid_out_reference=r.paid_out_reference,
                processed_at=r.processed_at,
            )
        )
    return views


async def _adjustment_views(session: AsyncSession, adjustments: list[AccountAdjustment]) -> list[schemas.AdjustmentOut]:
    if not adjustments:
        return []
    pupils = await _account_pupils(session, {a.fee_account_id for a in adjustments})
    bills = dict(
        (await session.execute(
            select(Invoice.id, Invoice.invoice_number).where(Invoice.id.in_({a.invoice_id for a in adjustments if a.invoice_id}))
        )).all()
    )
    people = await _people(session, {x for a in adjustments for x in (a.requested_by, a.approved_by, a.rejected_by)})
    views = []
    for a in adjustments:
        student_id, name, number = pupils[a.fee_account_id]
        views.append(
            schemas.AdjustmentOut(
                id=a.id,
                adjustment_number=a.adjustment_number,
                student_id=student_id,
                student_name=name,
                admission_number=number,
                invoice_number=bills.get(a.invoice_id) if a.invoice_id else None,
                adjustment_type=str(a.adjustment_type),
                amount_minor=a.amount_minor,
                currency=a.currency,
                reason=a.reason,
                status=str(a.status),
                requested_by_id=a.requested_by,
                requested_by_name=people.get(a.requested_by, "Someone"),
                requested_at=a.created_at,
                approved_by_name=people.get(a.approved_by) if a.approved_by else None,
                approved_at=a.approved_at,
                rejected_by_name=people.get(a.rejected_by) if a.rejected_by else None,
                rejection_reason=a.rejection_reason,
            )
        )
    return views


def _not_the_asker(asked_by: uuid.UUID, deciding: uuid.UUID, what: str) -> None:
    # The database refuses this too (CHECK). Said here in a sentence.
    if asked_by == deciding:
        raise ProblemError("PERMISSION_DENIED", f"{what} you asked for must be approved by somebody else.")


async def list_refunds(session: AsyncSession, scope: AccessScope, *, status: RefundStatus | None) -> list[schemas.RefundOut]:
    _require_any(scope, "see refunds")
    stmt = select(Refund)
    if status:
        stmt = stmt.where(Refund.status == status)
    rows = list((await session.scalars(stmt.order_by(Refund.created_at.desc()).limit(500))).all())
    return await _refund_views(session, rows)


async def request_refund(
    session: AsyncSession, scope: AccessScope, body: schemas.RequestRefund, requested_by: uuid.UUID
) -> schemas.RefundOut:
    _require_any(scope, "ask for refunds")
    payment = await session.get(Payment, body.payment_id)
    if payment is None:
        raise ProblemError.not_found("That payment")
    if payment.status not in (PaymentStatus.CONFIRMED, PaymentStatus.PARTIALLY_REFUNDED):
        raise ProblemError("STATE_INVALID", f"Payment {payment.receipt_number} cannot be refunded: it is {str(payment.status).lower().replace('_', ' ')}.")
    asked = await session.scalar(
        select(func.coalesce(func.sum(Refund.amount_minor), 0)).where(
            Refund.payment_id == payment.id, Refund.status.not_in([RefundStatus.REJECTED, RefundStatus.FAILED])
        )
    )
    left = payment.amount_minor - int(asked or 0)
    if body.amount_minor > left:
        raise ProblemError(
            "UNPROCESSABLE", f"At most {_cedis(left)} of payment {payment.receipt_number} can still be refunded."
        )
    refund = Refund(
        refund_number=await _number(session, "REFUND", _today().year),
        payment_id=payment.id,
        fee_account_id=payment.fee_account_id,
        amount_minor=body.amount_minor,
        currency=payment.currency,
        reason=body.reason.strip(),
        # Money paid online goes back the way it came, through the gateway.
        method=payment.method if payment.source == PaymentSource.GATEWAY else body.method,
        status=RefundStatus.REQUESTED,
        requested_by=requested_by,
    )
    session.add(refund)
    await session.flush()
    await session.refresh(refund)
    return (await _refund_views(session, [refund]))[0]


async def approve_refund(
    session: AsyncSession,
    scope: AccessScope,
    refund_id: uuid.UUID,
    body: schemas.ApproveRefund,
    approved_by: uuid.UUID,
    gateway: Callable[[], PaymentGateway],
) -> schemas.RefundOut:
    """The second person. An offline refund is handed over and paid out at
    once; an online one is sent back through the gateway, and completes when
    the gateway says it has gone (its webhook, or the sweep asking)."""
    _require_any(scope, "approve refunds")
    refund = await session.get(Refund, refund_id)
    if refund is None:
        raise ProblemError.not_found("That refund")
    if refund.status != RefundStatus.REQUESTED:
        raise ProblemError("STATE_INVALID", "That refund has already been decided.")
    _not_the_asker(refund.requested_by, approved_by, "A refund")
    payment = await session.get(Payment, refund.payment_id)
    assert payment is not None
    now = dt.datetime.now(dt.UTC)
    refund.approved_by = approved_by
    refund.approved_at = now
    refund.paid_out_reference = (body.paid_out_reference or "").strip() or None

    if payment.source == PaymentSource.OFFLINE:
        await _complete_refund(session, refund, payment, by=approved_by)
        return (await _refund_views(session, [refund]))[0]

    txn = await session.get(PaymentTransaction, payment.payment_transaction_id)
    assert txn is not None
    send = gateway()  # no gateway set up: refused before anything changes
    refund.status = RefundStatus.APPROVED
    await session.flush()
    try:
        result = await send.refund(
            reference=txn.reference, amount_minor=refund.amount_minor, currency=refund.currency, note=refund.reason[:200]
        )
    except GatewayError as error:
        refund.status = RefundStatus.FAILED
        refund.failure_reason = str(error)[:300]
        await session.flush()
        return (await _refund_views(session, [refund]))[0]
    refund.provider_refund_reference = result.provider_refund_id
    refund.status = RefundStatus.PROCESSING
    await session.flush()
    await _act_on_gateway_refund(session, refund, payment, result.status)
    return (await _refund_views(session, [refund]))[0]


async def _act_on_gateway_refund(session: AsyncSession, refund: Refund, payment: Payment, status: str) -> bool:
    """processed: done. failed: failed. Anything else: still with the gateway."""
    if status == "processed":
        await _complete_refund(session, refund, payment, by=refund.approved_by)
        return True
    if status == "failed":
        refund.status = RefundStatus.FAILED
        refund.failure_reason = "The payment service could not send the money back."
        await session.flush()
        return True
    return False


async def settle_refund(session: AsyncSession, gateway: Callable[[], PaymentGateway], refund: Refund) -> bool:
    """Asks the gateway about a refund it is still handling. True once it is settled."""
    if refund.status != RefundStatus.PROCESSING or not refund.provider_refund_reference:
        return False
    result = await gateway().fetch_refund(refund.provider_refund_reference)
    payment = await session.get(Payment, refund.payment_id)
    assert payment is not None
    return await _act_on_gateway_refund(session, refund, payment, result.status)


async def _complete_refund(session: AsyncSession, refund: Refund, payment: Payment, *, by: uuid.UUID | None) -> None:
    """The money has gone back: the ledger says so, and the payment pays for less."""
    # What the payment paid for is let go first; what is left of it pays again below.
    await _release(session, reason=f"Refund {refund.refund_number}", payment_id=payment.id)
    refund.status = RefundStatus.COMPLETED
    refund.processed_at = dt.datetime.now(dt.UTC)
    await session.flush()
    refunded = (await _refunded(session, [payment.id])).get(payment.id, 0)
    whole = refunded >= payment.amount_minor
    payment.status = PaymentStatus.REFUNDED if whole else PaymentStatus.PARTIALLY_REFUNDED
    if payment.payment_transaction_id:
        txn = await session.get(PaymentTransaction, payment.payment_transaction_id)
        if txn is not None and txn.status in (TxnStatus.SUCCEEDED, TxnStatus.PARTIALLY_REFUNDED):
            txn.status = TxnStatus.REFUNDED if whole else TxnStatus.PARTIALLY_REFUNDED
    await session.flush()

    account = await session.get(FeeAccount, payment.fee_account_id)
    assert account is not None
    await _post(
        session, account, LedgerEntryType.REFUND, refund.amount_minor,
        f"{refund.refund_number}: refund of {payment.receipt_number}, {str(refund.method).replace('_', ' ').lower()}",
        by=by, payment_id=payment.id, refund_id=refund.id,
    )
    await auto_allocate(session, account.id)


async def reject_refund(
    session: AsyncSession, scope: AccessScope, refund_id: uuid.UUID, reason: str, rejected_by: uuid.UUID
) -> schemas.RefundOut:
    _require_any(scope, "turn down refunds")
    refund = await session.get(Refund, refund_id)
    if refund is None:
        raise ProblemError.not_found("That refund")
    if refund.status != RefundStatus.REQUESTED:
        raise ProblemError("STATE_INVALID", "That refund has already been decided.")
    refund.status = RefundStatus.REJECTED
    refund.rejected_by = rejected_by
    refund.rejected_at = dt.datetime.now(dt.UTC)
    refund.rejection_reason = reason.strip()
    await session.flush()
    return (await _refund_views(session, [refund]))[0]


async def list_adjustments(
    session: AsyncSession, scope: AccessScope, *, status: ApprovalStatus | None
) -> list[schemas.AdjustmentOut]:
    _require_any(scope, "see adjustments")
    stmt = select(AccountAdjustment)
    if status:
        stmt = stmt.where(AccountAdjustment.status == status)
    rows = list((await session.scalars(stmt.order_by(AccountAdjustment.created_at.desc()).limit(500))).all())
    return await _adjustment_views(session, rows)


async def request_adjustment(
    session: AsyncSession, scope: AccessScope, body: schemas.RequestAdjustment, requested_by: uuid.UUID
) -> schemas.AdjustmentOut:
    _require_any(scope, "ask for adjustments")
    student = await session.get(Student, body.student_id)
    if student is None or student.deleted_at is not None:
        raise ProblemError.not_found("That pupil")
    account = await account_for(session, student.id)
    if body.invoice_id:
        invoice = await session.get(Invoice, body.invoice_id)
        if invoice is None or invoice.fee_account_id != account.id:
            raise ProblemError.not_found("That bill")
        if invoice.status not in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID):
            raise ProblemError("STATE_INVALID", f"Bill {invoice.invoice_number} has nothing left to pay.")
        owed = invoice.total_minor - invoice.amount_paid_minor
        if body.amount_minor > owed:
            raise ProblemError("UNPROCESSABLE", f"At most {_cedis(owed)} is still owed on bill {invoice.invoice_number}.")
    adjustment = AccountAdjustment(
        adjustment_number=await _number(session, "ADJUSTMENT", _today().year),
        fee_account_id=account.id,
        invoice_id=body.invoice_id,
        adjustment_type=AdjustmentType(body.adjustment_type),
        amount_minor=body.amount_minor,
        currency=account.currency,
        reason=body.reason.strip(),
        status=ApprovalStatus.PENDING,
        requested_by=requested_by,
    )
    session.add(adjustment)
    await session.flush()
    await session.refresh(adjustment)
    return (await _adjustment_views(session, [adjustment]))[0]


async def approve_adjustment(
    session: AsyncSession, scope: AccessScope, adjustment_id: uuid.UUID, approved_by: uuid.UUID
) -> schemas.AdjustmentOut:
    """The second person. The credit goes on the ledger and pays its bill first."""
    _require_any(scope, "approve adjustments")
    adjustment = await session.get(AccountAdjustment, adjustment_id)
    if adjustment is None:
        raise ProblemError.not_found("That adjustment")
    if adjustment.status != ApprovalStatus.PENDING:
        raise ProblemError("STATE_INVALID", "That adjustment has already been decided.")
    _not_the_asker(adjustment.requested_by, approved_by, "An adjustment")
    adjustment.status = ApprovalStatus.APPROVED
    adjustment.approved_by = approved_by
    adjustment.approved_at = dt.datetime.now(dt.UTC)
    await session.flush()

    account = await session.get(FeeAccount, adjustment.fee_account_id)
    assert account is not None
    write_off = adjustment.adjustment_type == AdjustmentType.WRITE_OFF
    number = await session.scalar(select(Invoice.invoice_number).where(Invoice.id == adjustment.invoice_id)) if adjustment.invoice_id else None
    await _post(
        session, account, LedgerEntryType.WRITE_OFF if write_off else LedgerEntryType.ADJUSTMENT_CREDIT, adjustment.amount_minor,
        f"{adjustment.adjustment_number}: {'written off' if write_off else 'credit'}{f' on {number}' if number else ''}: {adjustment.reason}",
        by=approved_by, invoice_id=adjustment.invoice_id, adjustment_id=adjustment.id,
    )
    await auto_allocate(session, account.id, first=adjustment.invoice_id)
    return (await _adjustment_views(session, [adjustment]))[0]


async def reject_adjustment(
    session: AsyncSession, scope: AccessScope, adjustment_id: uuid.UUID, reason: str, rejected_by: uuid.UUID
) -> schemas.AdjustmentOut:
    _require_any(scope, "turn down adjustments")
    adjustment = await session.get(AccountAdjustment, adjustment_id)
    if adjustment is None:
        raise ProblemError.not_found("That adjustment")
    if adjustment.status != ApprovalStatus.PENDING:
        raise ProblemError("STATE_INVALID", "That adjustment has already been decided.")
    adjustment.status = ApprovalStatus.REJECTED
    adjustment.rejected_by = rejected_by
    adjustment.rejected_at = dt.datetime.now(dt.UTC)
    adjustment.rejection_reason = reason.strip()
    await session.flush()
    return (await _adjustment_views(session, [adjustment]))[0]


async def reverse_payment(
    session: AsyncSession, scope: AccessScope, payment_id: uuid.UUID, reason: str, reversed_by: uuid.UUID
) -> schemas.PaymentOut:
    """A bounced cheque, or a slip never paid in. The payment stays on record and
    pays for nothing; what it paid for is owed again."""
    _require_any(scope, "reverse payments")
    payment = await session.get(Payment, payment_id)
    if payment is None:
        raise ProblemError.not_found("That payment")
    if payment.source != PaymentSource.OFFLINE:
        raise ProblemError("STATE_INVALID", "Only a payment recorded at the school can be reversed here.")
    if payment.status != PaymentStatus.CONFIRMED:
        raise ProblemError("STATE_INVALID", f"Payment {payment.receipt_number} is {str(payment.status).lower().replace('_', ' ')}, so it cannot be reversed.")
    open_refunds = await session.scalar(
        select(func.count()).where(Refund.payment_id == payment.id, Refund.status.not_in([RefundStatus.REJECTED, RefundStatus.FAILED]))
    )
    if open_refunds:
        raise ProblemError("STATE_INVALID", "This payment has a refund asked for or made, so it cannot be reversed.")

    await _release(session, reason=f"Payment reversed: {reason.strip()}", payment_id=payment.id)
    payment.status = PaymentStatus.REVERSED
    payment.reversed_by = reversed_by
    payment.reversed_at = dt.datetime.now(dt.UTC)
    payment.reversal_reason = reason.strip()
    await session.flush()
    account = await session.get(FeeAccount, payment.fee_account_id)
    assert account is not None
    await _post(
        session, account, LedgerEntryType.PAYMENT_REVERSAL, payment.amount_minor,
        f"{payment.receipt_number} reversed: {reason.strip()}",
        by=reversed_by, payment_id=payment.id,
    )
    await auto_allocate(session, account.id)
    return (await _payment_views(session, [payment]))[0]
