"""Fees, bills, the ledger and offline payments — schema §19, API §20, stage 1.

Who may do what is decided by the routes; this module keeps the books:

* BILLS are planned from the price list against each pupil (class, year
  group, boarding, new or not), shown as a dry run, saved as DRAFTs, and
  then ISSUED, which numbers them, freezes them (trigger) and posts one
  INVOICE_CHARGE debit per line to the pupil's ledger.
* PAYMENTS recorded at the bursary credit the ledger once (unique index) and
  are then allocated to the oldest unpaid instalments. Whatever is left is
  credit, used up by the next bill as soon as it is issued.
* VOIDING releases the invoice's allocations (the money becomes credit),
  and posts INVOICE_VOID credits reversing each charge. Nothing is deleted.

The database numbers ledger entries, keeps balances and chains hashes; it
recomputes what every invoice has been paid. Nothing here can make those
disagree, and the reconciliation report proves they do not.
"""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass, field

from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.academic.structure import _today
from app.auth.scope import AccessScope
from app.common import refs
from app.common.problem import ProblemError
from app.finance import schemas
from app.models.academic import AcademicPeriod, AcademicYear, ClassGroup, ClassGroupEnrollment
from app.models.enums import (
    AccessCondition,
    ClassEnrollmentStatus,
    FeeFrequency,
    InvoiceStatus,
    InvoiceType,
    LedgerDirection,
    LedgerEntryType,
    PaymentSource,
    PaymentStatus,
    StudentStatus,
)
from app.models.finance import (
    FeeAccount,
    FeeCategory,
    FeeItem,
    Invoice,
    InvoiceInstalment,
    InvoiceLine,
    LedgerEntry,
    Payment,
    PaymentAllocation,
)
from app.models.identity import User
from app.models.people import Student

CURRENCY = "GHS"


def _require_any(scope: AccessScope, action: str) -> None:
    scope.require(AccessCondition.ANY_IN_SCOPE, action)


async def _number(session: AsyncSession, kind: str, year: int) -> str:
    """INV-2026-000001: gap-free, the counter locked until this transaction ends."""
    prefix = {"INVOICE": "INV", "RECEIPT": "RCT"}[kind]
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
class _Plan:
    pupil: _Pupil
    items: list[tuple[FeeItem, FeeCategory]] = field(default_factory=list)

    @property
    def total(self) -> int:
        return sum(item.amount_minor for item, _ in self.items if item.is_mandatory)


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

    plans, skipped = [], []
    for pupil in pupils:
        name = f"{pupil.user.first_name} {pupil.user.last_name}"
        if pupil.student.id in billed:
            skipped.append(schemas.SkippedPupil(student_id=pupil.student.id, student_name=name, reason="Already billed for this term"))
            continue
        plan = _Plan(pupil)
        for item, category in items:
            if _applies(item, pupil, year, ever, this_year):
                plan.items.append((item, category))
        if not plan.items:
            skipped.append(schemas.SkippedPupil(student_id=pupil.student.id, student_name=name, reason="No fee applies"))
            continue
        plans.append(plan)
    return plans, skipped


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
                    fee_item_id=item.id,
                    description=item.name,
                    category_name=category.name,
                    amount_minor=item.amount_minor,
                    is_mandatory=item.is_mandatory,
                )
                for item, category in p.items
            ],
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
                subtotal_minor=plan.total,
                discount_minor=0,
                total_minor=plan.total,
            )
            session.add(invoice)
            await session.flush()
            for order, (item, _category) in enumerate(plan.items):
                session.add(
                    InvoiceLine(
                        invoice_id=invoice.id,
                        fee_item_id=item.id,
                        fee_category_id=item.fee_category_id,
                        description=item.name,
                        quantity=1,
                        unit_amount_minor=item.amount_minor,
                        gross_amount_minor=item.amount_minor,
                        discount_minor=0,
                        net_amount_minor=item.amount_minor,
                        is_mandatory=item.is_mandatory,
                        # Optional items wait for a parent to opt in (A29).
                        is_opted_in=item.is_mandatory,
                        sort_order=order,
                    )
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
        invoice.invoice_number = await _number(session, "INVOICE", today.year)
        invoice.status = InvoiceStatus.ISSUED if invoice.total_minor > 0 else InvoiceStatus.PAID
        invoice.issue_date = today
        invoice.due_date = body.due_date
        invoice.issued_by = issued_by
        invoice.issued_at = now
        if invoice.total_minor > 0:
            session.add(
                InvoiceInstalment(
                    invoice_id=invoice.id, sequence=1, due_date=body.due_date, amount_minor=invoice.total_minor
                )
            )
        await session.flush()

        account = await session.get(FeeAccount, invoice.fee_account_id)
        assert account is not None
        lines = (await session.scalars(select(InvoiceLine).where(InvoiceLine.invoice_id == invoice.id).order_by(InvoiceLine.sort_order))).all()
        for line in lines:
            if line.net_amount_minor > 0 and (line.is_mandatory or line.is_opted_in):
                await _post(
                    session, account, LedgerEntryType.INVOICE_CHARGE, line.net_amount_minor,
                    f"{invoice.invoice_number}: {line.description}",
                    by=issued_by, invoice_id=invoice.id, invoice_line_id=line.id,
                )
        total += invoice.total_minor
        await auto_allocate(session, account.id)
    return schemas.IssuedOut(issued=len(drafts), total_minor=total)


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
    for charge in charges:
        await _post(
            session, account, LedgerEntryType.INVOICE_VOID, charge.amount_minor,
            f"{invoice.invoice_number} voided: {reason.strip()}",
            by=voided_by, invoice_id=invoice.id, invoice_line_id=charge.invoice_line_id, reverses=charge.id,
        )
    await auto_allocate(session, account.id)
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


async def auto_allocate(session: AsyncSession, account_id: uuid.UUID) -> None:
    """Unallocated money to the oldest unpaid instalments, payment by payment."""
    payments = list(
        (
            await session.scalars(
                select(Payment)
                .where(Payment.fee_account_id == account_id, Payment.status == PaymentStatus.CONFIRMED)
                .order_by(Payment.paid_at, Payment.created_at)
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    if not payments:
        return
    used = dict(
        (
            await session.execute(
                select(PaymentAllocation.payment_id, func.sum(PaymentAllocation.amount_minor))
                .where(
                    PaymentAllocation.payment_id.in_([p.id for p in payments]),
                    PaymentAllocation.released_at.is_(None),
                )
                .group_by(PaymentAllocation.payment_id)
            )
        ).all()
    )
    free = {p.id: p.amount_minor - int(used.get(p.id, 0)) for p in payments}
    if not any(amount > 0 for amount in free.values()):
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
    # What each instalment still lacks, counted here as allocations are made,
    # since the trigger's recomputation is not visible on these objects.
    lacking = {inst.id: inst.amount_minor - inst.amount_paid_minor for inst, _ in open_rows}

    for payment in payments:
        for inst, invoice in open_rows:
            if free[payment.id] <= 0:
                break
            amount = min(free[payment.id], lacking[inst.id])
            if amount <= 0:
                continue
            session.add(
                PaymentAllocation(
                    payment_id=payment.id, invoice_id=invoice.id, instalment_id=inst.id, amount_minor=amount
                )
            )
            await session.flush()
            free[payment.id] -= amount
            lacking[inst.id] -= amount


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
                discount_minor=line.discount_minor,
                net_amount_minor=line.net_amount_minor,
                is_mandatory=line.is_mandatory,
                opted_in=line.is_mandatory or line.is_opted_in,
            )
        )
    instalments: dict[uuid.UUID, list] = {}
    for inst in (
        await session.scalars(select(InvoiceInstalment).where(InvoiceInstalment.invoice_id.in_(ids)).order_by(InvoiceInstalment.sequence))
    ).all():
        await session.refresh(inst)
        instalments.setdefault(inst.invoice_id, []).append(schemas.InstalmentOut.model_validate(inst))

    today = _today()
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
                overdue=bool(
                    i.due_date and i.due_date < today and owed > 0
                    and i.status in (InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID)
                ),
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
                method=str(p.method),
                channel_detail=p.channel_detail,
                offline_reference=p.offline_reference,
                amount_minor=p.amount_minor,
                currency=p.currency,
                paid_at=p.paid_at,
                recorded_by_name=recorders.get(p.recorded_by),
                status=str(p.status),
                allocations=allocations.get(p.id, []),
                unallocated_minor=p.amount_minor - allocated,
                balance_after_minor=int(balances.get(p.id, 0)),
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
    return schemas.AccountOut(
        student_id=student.id,
        student_name=name,
        admission_number=number,
        currency=fee_account.currency,
        balance_minor=fee_account.balance_minor,
        overdue_minor=await _overdue(session, fee_account.id),
        invoices=await _invoice_views(session, invoices),
        payments=await _payment_views(session, payments),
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
    rows = (
        await session.execute(
            select(
                ClassGroup.id,
                ClassGroup.name,
                func.count(func.distinct(Invoice.student_id)),
                func.coalesce(func.sum(Invoice.total_minor), 0),
                func.coalesce(func.sum(Invoice.amount_paid_minor), 0),
            )
            .select_from(Invoice)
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
            collected_minor=int(paid),
            outstanding_minor=int(billed) - int(paid),
        )
        for gid, name, pupils, billed, paid in rows
    ]
    return schemas.CollectionsOut(
        currency=CURRENCY,
        rows=out,
        billed_minor=sum(r.billed_minor for r in out),
        collected_minor=sum(r.collected_minor for r in out),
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
