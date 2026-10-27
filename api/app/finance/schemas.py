"""Fees request and response shapes — 02-api-surface.md §20.

Amounts are integer minor units (pesewas) on the wire as well: ``amountMinor``
2500 is GH₵ 25.00. A float never carries money anywhere in this system, and
the client formats for display.
"""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

from app.common.schemas import CamelModel

Strict = ConfigDict(extra="forbid", populate_by_name=True)
Money = int


# ── Categories and items ────────────────────────────────────────────────────


class CategoryOut(CamelModel):
    id: uuid.UUID
    code: str
    name: str
    description: str | None
    is_system: bool = Field(serialization_alias="isSystem")
    is_active: bool = Field(serialization_alias="isActive")


class CreateCategory(BaseModel):
    model_config = Strict
    code: str = Field(min_length=2, max_length=30, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=2, max_length=80)
    description: str | None = Field(default=None, max_length=300)

    @field_validator("code")
    @classmethod
    def _upper(cls, value: str) -> str:
        return value.strip().upper()


class FeeItemOut(CamelModel):
    id: uuid.UUID
    fee_category_id: uuid.UUID = Field(serialization_alias="feeCategoryId")
    name: str
    description: str | None
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    frequency: str
    academic_year_id: uuid.UUID | None = Field(serialization_alias="academicYearId")
    academic_period_id: uuid.UUID | None = Field(serialization_alias="academicPeriodId")
    level_id: uuid.UUID | None = Field(serialization_alias="levelId")
    year_group_id: uuid.UUID | None = Field(serialization_alias="yearGroupId")
    class_group_id: uuid.UUID | None = Field(serialization_alias="classGroupId")
    boarding_applicability: str = Field(serialization_alias="boardingApplicability")
    new_students_only: bool = Field(serialization_alias="newStudentsOnly")
    is_mandatory: bool = Field(serialization_alias="isMandatory")
    is_active: bool = Field(serialization_alias="isActive")


class CreateFeeItem(BaseModel):
    """Who it applies to: every field set must match the pupil; unset means any."""

    model_config = Strict

    fee_category_id: uuid.UUID = Field(alias="feeCategoryId")
    name: str = Field(min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=300)
    amount_minor: Money = Field(alias="amountMinor", ge=0, le=100_000_000_00)
    frequency: Literal["PER_PERIOD", "PER_YEAR", "ONE_TIME"]
    academic_year_id: uuid.UUID | None = Field(default=None, alias="academicYearId")
    academic_period_id: uuid.UUID | None = Field(default=None, alias="academicPeriodId")
    level_id: uuid.UUID | None = Field(default=None, alias="levelId")
    year_group_id: uuid.UUID | None = Field(default=None, alias="yearGroupId")
    class_group_id: uuid.UUID | None = Field(default=None, alias="classGroupId")
    boarding_applicability: Literal["ALL", "BOARDERS", "DAY_STUDENTS"] = Field(
        default="ALL", alias="boardingApplicability"
    )
    new_students_only: bool = Field(default=False, alias="newStudentsOnly")
    is_mandatory: bool = Field(default=True, alias="isMandatory")


class UpdateFeeItem(BaseModel):
    model_config = Strict
    name: str | None = Field(default=None, min_length=2, max_length=120)
    description: str | None = Field(default=None, max_length=300)
    #: Refused by the database once an issued bill uses the item.
    amount_minor: Money | None = Field(default=None, alias="amountMinor", ge=0, le=100_000_000_00)
    is_active: bool | None = Field(default=None, alias="isActive")

    @model_validator(mode="after")
    def _something(self) -> "UpdateFeeItem":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


# ── Bills ───────────────────────────────────────────────────────────────────


class GenerateBills(BaseModel):
    model_config = Strict
    academic_period_id: uuid.UUID = Field(alias="academicPeriodId")
    class_group_id: uuid.UUID | None = Field(default=None, alias="classGroupId")
    #: True: show what would be billed and change nothing.
    dry_run: bool = Field(default=True, alias="dryRun")


class PlannedLine(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    fee_item_id: uuid.UUID = Field(serialization_alias="feeItemId")
    description: str
    category_name: str = Field(serialization_alias="categoryName")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    #: False for an optional item: listed, but charged only once a parent opts in.
    is_mandatory: bool = Field(serialization_alias="isMandatory")
    discount_minor: Money = Field(serialization_alias="discountMinor")
    discounts: list[LineDiscountOut]


class PlannedBill(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    class_name: str | None = Field(serialization_alias="className")
    lines: list[PlannedLine]
    subtotal_minor: Money = Field(serialization_alias="subtotalMinor")
    discount_minor: Money = Field(serialization_alias="discountMinor")
    total_minor: Money = Field(serialization_alias="totalMinor")


class SkippedPupil(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    reason: str


class GenerateOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    dry_run: bool = Field(serialization_alias="dryRun")
    bills: list[PlannedBill]
    skipped: list[SkippedPupil]
    total_minor: Money = Field(serialization_alias="totalMinor")
    currency: str


class IssueBills(BaseModel):
    """Issues every draft bill for the term (or one class), all due on one date,
    or split by an instalment plan whose first part is due then."""

    model_config = Strict
    academic_period_id: uuid.UUID = Field(alias="academicPeriodId")
    class_group_id: uuid.UUID | None = Field(default=None, alias="classGroupId")
    due_date: dt.date = Field(alias="dueDate")
    instalment_plan_id: uuid.UUID | None = Field(default=None, alias="instalmentPlanId")


class IssuedOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    issued: int
    total_minor: Money = Field(serialization_alias="totalMinor")


class VoidInvoice(BaseModel):
    model_config = Strict
    reason: str = Field(min_length=3, max_length=300)


class LineDiscountOut(BaseModel):
    """One award's part of a line's discount, by the scheme's name."""

    model_config = ConfigDict(populate_by_name=True)
    name: str
    amount_minor: Money = Field(serialization_alias="amountMinor")


class InvoiceLineOut(CamelModel):
    description: str
    category_name: str = Field(serialization_alias="categoryName")
    quantity: int
    unit_amount_minor: Money = Field(serialization_alias="unitAmountMinor")
    gross_amount_minor: Money = Field(serialization_alias="grossAmountMinor")
    discount_minor: Money = Field(serialization_alias="discountMinor")
    discounts: list[LineDiscountOut]
    net_amount_minor: Money = Field(serialization_alias="netAmountMinor")
    is_mandatory: bool = Field(serialization_alias="isMandatory")
    #: Charged: mandatory, or optional and opted into.
    opted_in: bool = Field(serialization_alias="optedIn")


class InstalmentOut(CamelModel):
    sequence: int
    due_date: dt.date = Field(serialization_alias="dueDate")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    amount_paid_minor: Money = Field(serialization_alias="amountPaidMinor")
    status: str


class InvoiceOut(BaseModel):
    """For staff. Parents get the same without ids (InvoiceForFamilyOut)."""

    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    invoice_number: str | None = Field(serialization_alias="invoiceNumber")
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    period_name: str | None = Field(serialization_alias="periodName")
    status: str
    issue_date: dt.date | None = Field(serialization_alias="issueDate")
    due_date: dt.date | None = Field(serialization_alias="dueDate")
    #: Derived from the due date and what is unpaid, never stored.
    overdue: bool
    currency: str
    subtotal_minor: Money = Field(serialization_alias="subtotalMinor")
    discount_minor: Money = Field(serialization_alias="discountMinor")
    total_minor: Money = Field(serialization_alias="totalMinor")
    amount_paid_minor: Money = Field(serialization_alias="amountPaidMinor")
    balance_minor: Money = Field(serialization_alias="balanceMinor")
    void_reason: str | None = Field(serialization_alias="voidReason")
    lines: list[InvoiceLineOut]
    instalments: list[InstalmentOut]


# ── Payments ────────────────────────────────────────────────────────────────


class RecordPayment(BaseModel):
    """Cash at the bursary, a cheque, a bank deposit slip, a MoMo transfer seen."""

    model_config = Strict
    student_id: uuid.UUID = Field(alias="studentId")
    amount_minor: Money = Field(alias="amountMinor", gt=0, le=100_000_000_00)
    method: Literal["CASH", "CHEQUE", "BANK_TRANSFER", "MOBILE_MONEY", "OTHER"]
    #: The slip, cheque or teller number. Required for everything but cash, and
    #: the same one cannot be recorded twice.
    offline_reference: str | None = Field(default=None, alias="offlineReference", max_length=80)
    channel_detail: str | None = Field(default=None, alias="channelDetail", max_length=60)
    payer_name: str = Field(alias="payerName", min_length=2, max_length=120)
    #: When the money changed hands, with its timezone. Defaults to now.
    paid_at: AwareDatetime | None = Field(default=None, alias="paidAt")
    notes: str | None = Field(default=None, max_length=300)

    @model_validator(mode="after")
    def _reference_unless_cash(self) -> "RecordPayment":
        if self.method != "CASH" and not (self.offline_reference or "").strip():
            raise ValueError("Give the slip, cheque or transaction number.")
        return self


class AllocationOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    invoice_number: str | None = Field(serialization_alias="invoiceNumber")
    amount_minor: Money = Field(serialization_alias="amountMinor")


class PaymentOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    receipt_number: str = Field(serialization_alias="receiptNumber")
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    payer_name: str = Field(serialization_alias="payerName")
    #: OFFLINE (recorded at the school) or GATEWAY (paid online).
    source: str
    method: str
    channel_detail: str | None = Field(serialization_alias="channelDetail")
    offline_reference: str | None = Field(serialization_alias="offlineReference")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    paid_at: dt.datetime = Field(serialization_alias="paidAt")
    recorded_by_name: str | None = Field(serialization_alias="recordedByName")
    status: str
    allocations: list[AllocationOut]
    #: What this payment has not yet paid for: credit for the next bill.
    unallocated_minor: Money = Field(serialization_alias="unallocatedMinor")
    #: The account balance after this payment, for the receipt.
    balance_after_minor: Money = Field(serialization_alias="balanceAfterMinor")
    #: Handed back so far, by approved refunds.
    refunded_minor: Money = Field(serialization_alias="refundedMinor")
    reversed_at: dt.datetime | None = Field(serialization_alias="reversedAt")
    reversal_reason: str | None = Field(serialization_alias="reversalReason")


# ── Accounts ────────────────────────────────────────────────────────────────


class LedgerEntryOut(CamelModel):
    entry_number: int = Field(serialization_alias="entryNumber")
    created_at: dt.datetime = Field(serialization_alias="createdAt")
    effective_date: dt.date = Field(serialization_alias="effectiveDate")
    entry_type: str = Field(serialization_alias="entryType")
    direction: str
    amount_minor: Money = Field(serialization_alias="amountMinor")
    balance_after_minor: Money = Field(serialization_alias="balanceAfterMinor")
    description: str


class AccountOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    currency: str
    #: Positive: owes. Negative: credit for the next bill.
    balance_minor: Money = Field(serialization_alias="balanceMinor")
    overdue_minor: Money = Field(serialization_alias="overdueMinor")
    invoices: list[InvoiceOut]
    payments: list[PaymentOut]
    refunds: list[RefundOut]
    adjustments: list[AdjustmentOut]


class InvoiceForFamilyOut(BaseModel):
    """An invoice as a parent or pupil sees it: no internal ids (E1)."""

    model_config = ConfigDict(populate_by_name=True)
    ref: str
    invoice_number: str | None = Field(serialization_alias="invoiceNumber")
    period_name: str | None = Field(serialization_alias="periodName")
    status: str
    issue_date: dt.date | None = Field(serialization_alias="issueDate")
    due_date: dt.date | None = Field(serialization_alias="dueDate")
    overdue: bool
    currency: str
    subtotal_minor: Money = Field(serialization_alias="subtotalMinor")
    discount_minor: Money = Field(serialization_alias="discountMinor")
    total_minor: Money = Field(serialization_alias="totalMinor")
    amount_paid_minor: Money = Field(serialization_alias="amountPaidMinor")
    balance_minor: Money = Field(serialization_alias="balanceMinor")
    lines: list[InvoiceLineOut]
    instalments: list[InstalmentOut]


class ReceiptForFamilyOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    receipt_number: str = Field(serialization_alias="receiptNumber")
    payer_name: str = Field(serialization_alias="payerName")
    method: str
    #: CONFIRMED, PARTIALLY_REFUNDED, REFUNDED or REVERSED (a bounced cheque).
    status: str
    refunded_minor: Money = Field(serialization_alias="refundedMinor")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    paid_at: dt.datetime = Field(serialization_alias="paidAt")
    allocations: list[AllocationOut]


class FeesForFamilyOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_ref: str = Field(serialization_alias="studentRef")
    student_name: str = Field(serialization_alias="studentName")
    currency: str
    balance_minor: Money = Field(serialization_alias="balanceMinor")
    overdue_minor: Money = Field(serialization_alias="overdueMinor")
    invoices: list[InvoiceForFamilyOut]
    payments: list[ReceiptForFamilyOut]


# ── Reports ─────────────────────────────────────────────────────────────────


class CollectionRow(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    class_group_id: uuid.UUID | None = Field(serialization_alias="classGroupId")
    class_name: str = Field(serialization_alias="className")
    pupils: int
    billed_minor: Money = Field(serialization_alias="billedMinor")
    #: Money actually received against these bills.
    collected_minor: Money = Field(serialization_alias="collectedMinor")
    #: Cleared by approved credits and write-offs: owed no longer, never received.
    adjusted_minor: Money = Field(serialization_alias="adjustedMinor")
    outstanding_minor: Money = Field(serialization_alias="outstandingMinor")


class CollectionsOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    currency: str
    rows: list[CollectionRow]
    billed_minor: Money = Field(serialization_alias="billedMinor")
    collected_minor: Money = Field(serialization_alias="collectedMinor")
    adjusted_minor: Money = Field(serialization_alias="adjustedMinor")
    outstanding_minor: Money = Field(serialization_alias="outstandingMinor")


class DefaulterOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    class_name: str | None = Field(serialization_alias="className")
    balance_minor: Money = Field(serialization_alias="balanceMinor")
    #: Unpaid instalments by days past due.
    days_0_30_minor: Money = Field(serialization_alias="days0To30Minor")
    days_31_60_minor: Money = Field(serialization_alias="days31To60Minor")
    days_61_90_minor: Money = Field(serialization_alias="days61To90Minor")
    days_over_90_minor: Money = Field(serialization_alias="daysOver90Minor")


class ReconciliationOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    accounts_checked: int = Field(serialization_alias="accountsChecked")
    entries_checked: int = Field(serialization_alias="entriesChecked")
    #: Empty when every balance matches its entries and every hash chain holds.
    problems: list[str]


# ── Discounts and scholarships (stage 2) ────────────────────────────────────

Kind = Literal["DISCOUNT", "SCHOLARSHIP", "BURSARY", "SIBLING", "STAFF_CHILD", "WAIVER"]


class DiscountSchemeOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    name: str
    kind: str
    calc_method: str = Field(serialization_alias="calcMethod")
    percent_bp: int | None = Field(serialization_alias="percentBp")
    fixed_amount_minor: Money | None = Field(serialization_alias="fixedAmountMinor")
    max_amount_minor: Money | None = Field(serialization_alias="maxAmountMinor")
    currency: str
    sponsor_name: str | None = Field(serialization_alias="sponsorName")
    is_active: bool = Field(serialization_alias="isActive")
    #: Empty: every category.
    fee_category_ids: list[uuid.UUID] = Field(serialization_alias="feeCategoryIds")


class CreateDiscountScheme(BaseModel):
    """A percentage of each line it covers (capped per bill by maxAmountMinor),
    or a fixed amount per bill spread over those lines."""

    model_config = Strict
    name: str = Field(min_length=2, max_length=120)
    kind: Kind
    calc_method: Literal["PERCENT", "FIXED"] = Field(alias="calcMethod")
    #: Basis points: 5000 is half.
    percent_bp: int | None = Field(default=None, alias="percentBp", ge=1, le=10000)
    fixed_amount_minor: Money | None = Field(default=None, alias="fixedAmountMinor", gt=0, le=100_000_000_00)
    max_amount_minor: Money | None = Field(default=None, alias="maxAmountMinor", gt=0, le=100_000_000_00)
    sponsor_name: str | None = Field(default=None, alias="sponsorName", max_length=120)
    fee_category_ids: list[uuid.UUID] = Field(default_factory=list, alias="feeCategoryIds", max_length=30)

    @model_validator(mode="after")
    def _one_value(self) -> "CreateDiscountScheme":
        if self.calc_method == "PERCENT":
            if self.percent_bp is None or self.fixed_amount_minor is not None:
                raise ValueError("A percentage discount needs its percentage, and no fixed amount.")
        else:
            if self.fixed_amount_minor is None or self.percent_bp is not None:
                raise ValueError("A fixed discount needs its amount, and no percentage.")
            if self.max_amount_minor is not None:
                raise ValueError("A fixed discount is its own limit; leave the cap out.")
        return self


class UpdateDiscountScheme(BaseModel):
    """Only its name, sponsor and whether it is offered: what it is worth is fixed."""

    model_config = Strict
    name: str | None = Field(default=None, min_length=2, max_length=120)
    sponsor_name: str | None = Field(default=None, alias="sponsorName", max_length=120)
    is_active: bool | None = Field(default=None, alias="isActive")

    @model_validator(mode="after")
    def _something(self) -> "UpdateDiscountScheme":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


class AwardOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    scheme_id: uuid.UUID = Field(serialization_alias="schemeId")
    scheme_name: str = Field(serialization_alias="schemeName")
    kind: str
    calc_method: str = Field(serialization_alias="calcMethod")
    #: What this award is worth: the scheme's value, or the award's own.
    percent_bp: int | None = Field(serialization_alias="percentBp")
    amount_minor: Money | None = Field(serialization_alias="amountMinor")
    max_amount_minor: Money | None = Field(serialization_alias="maxAmountMinor")
    valid_from_period_id: uuid.UUID = Field(serialization_alias="validFromPeriodId")
    valid_from_name: str = Field(serialization_alias="validFromName")
    valid_to_period_id: uuid.UUID | None = Field(serialization_alias="validToPeriodId")
    valid_to_name: str | None = Field(serialization_alias="validToName")
    reason: str
    status: str
    #: So a screen can leave Approve off the asker's own requests (the API refuses anyway).
    requested_by_id: uuid.UUID = Field(serialization_alias="requestedById")
    requested_by_name: str = Field(serialization_alias="requestedByName")
    requested_at: dt.datetime = Field(serialization_alias="requestedAt")
    approved_by_name: str | None = Field(serialization_alias="approvedByName")
    approved_at: dt.datetime | None = Field(serialization_alias="approvedAt")
    revoked_by_name: str | None = Field(serialization_alias="revokedByName")
    revoked_at: dt.datetime | None = Field(serialization_alias="revokedAt")
    revoke_reason: str | None = Field(serialization_alias="revokeReason")


class RequestAward(BaseModel):
    """Asked for by one person; somebody else approves it (A31)."""

    model_config = Strict
    student_id: uuid.UUID = Field(alias="studentId")
    discount_scheme_id: uuid.UUID = Field(alias="discountSchemeId")
    valid_from_period_id: uuid.UUID = Field(alias="validFromPeriodId")
    #: Leave out for "until revoked".
    valid_to_period_id: uuid.UUID | None = Field(default=None, alias="validToPeriodId")
    #: This pupil's own value, instead of the scheme's (same kind of value).
    override_percent_bp: int | None = Field(default=None, alias="overridePercentBp", ge=1, le=10000)
    override_amount_minor: Money | None = Field(default=None, alias="overrideAmountMinor", gt=0, le=100_000_000_00)
    reason: str = Field(min_length=3, max_length=300)

    @model_validator(mode="after")
    def _one_override(self) -> "RequestAward":
        if self.override_percent_bp is not None and self.override_amount_minor is not None:
            raise ValueError("Give this pupil a percentage or an amount, not both.")
        return self


class RevokeAward(BaseModel):
    model_config = Strict
    reason: str = Field(min_length=3, max_length=300)


# ── Instalment plans (stage 2) ──────────────────────────────────────────────


class Split(BaseModel):
    model_config = Strict
    percent_bp: int = Field(alias="percentBp", ge=1, le=10000)
    #: Days after the bill's first due date. The first part is usually 0.
    due_offset_days: int = Field(alias="dueOffsetDays", ge=0, le=3650)


class SplitOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    percent_bp: int = Field(serialization_alias="percentBp")
    due_offset_days: int = Field(serialization_alias="dueOffsetDays")


def _check_splits(splits: list[Split]) -> list[Split]:
    if sum(s.percent_bp for s in splits) != 10000:
        raise ValueError("The parts must add up to 100%.")
    offsets = [s.due_offset_days for s in splits]
    if offsets != sorted(set(offsets)):
        raise ValueError("Each part must be due after the one before.")
    return splits


class PlanOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    name: str
    level_id: uuid.UUID | None = Field(serialization_alias="levelId")
    splits: list[SplitOut]
    is_active: bool = Field(serialization_alias="isActive")


class CreatePlan(BaseModel):
    model_config = Strict
    name: str = Field(min_length=2, max_length=120)
    level_id: uuid.UUID | None = Field(default=None, alias="levelId")
    splits: list[Split] = Field(min_length=1, max_length=12)

    @field_validator("splits")
    @classmethod
    def _valid(cls, splits: list[Split]) -> list[Split]:
        return _check_splits(splits)


class UpdatePlan(BaseModel):
    model_config = Strict
    name: str | None = Field(default=None, min_length=2, max_length=120)
    is_active: bool | None = Field(default=None, alias="isActive")

    @model_validator(mode="after")
    def _something(self) -> "UpdatePlan":
        if not self.model_fields_set:
            raise ValueError("Nothing to change.")
        return self


class InstalmentIn(BaseModel):
    model_config = Strict
    due_date: dt.date = Field(alias="dueDate")
    amount_minor: Money = Field(alias="amountMinor", gt=0, le=100_000_000_00)


class Reschedule(BaseModel):
    """A new schedule for a bill nothing has been paid on: a plan from its
    first due date, or the parts themselves. They must add up to the bill."""

    model_config = Strict
    instalment_plan_id: uuid.UUID | None = Field(default=None, alias="instalmentPlanId")
    first_due_date: dt.date | None = Field(default=None, alias="firstDueDate")
    instalments: list[InstalmentIn] | None = Field(default=None, max_length=12)

    @model_validator(mode="after")
    def _one_way(self) -> "Reschedule":
        by_plan = self.instalment_plan_id is not None
        if by_plan == (self.instalments is not None):
            raise ValueError("Give a plan and its first due date, or the instalments, not both.")
        if by_plan and self.first_due_date is None:
            raise ValueError("Give the date the first part is due.")
        if self.instalments is not None:
            dates = [i.due_date for i in self.instalments]
            if not dates or dates != sorted(set(dates)):
                raise ValueError("Each part must be due after the one before.")
        return self


# ── Refunds, credits and write-offs, reversals (stage 3a) ───────────────────

Method = Literal["CASH", "CHEQUE", "BANK_TRANSFER", "MOBILE_MONEY", "OTHER"]


class RefundOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    refund_number: str = Field(serialization_alias="refundNumber")
    payment_id: uuid.UUID = Field(serialization_alias="paymentId")
    receipt_number: str = Field(serialization_alias="receiptNumber")
    #: The payment's: OFFLINE refunds are handed over; GATEWAY ones go back online.
    source: str
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    method: str
    reason: str
    failure_reason: str | None = Field(serialization_alias="failureReason")
    status: str
    requested_by_id: uuid.UUID = Field(serialization_alias="requestedById")
    requested_by_name: str = Field(serialization_alias="requestedByName")
    requested_at: dt.datetime = Field(serialization_alias="requestedAt")
    approved_by_name: str | None = Field(serialization_alias="approvedByName")
    approved_at: dt.datetime | None = Field(serialization_alias="approvedAt")
    rejected_by_name: str | None = Field(serialization_alias="rejectedByName")
    rejection_reason: str | None = Field(serialization_alias="rejectionReason")
    paid_out_reference: str | None = Field(serialization_alias="paidOutReference")
    processed_at: dt.datetime | None = Field(serialization_alias="processedAt")


class RequestRefund(BaseModel):
    """Part or all of an offline payment, handed back. Somebody else approves it (A31)."""

    model_config = Strict
    payment_id: uuid.UUID = Field(alias="paymentId")
    amount_minor: Money = Field(alias="amountMinor", gt=0, le=100_000_000_00)
    #: How it goes back to the payer.
    method: Method
    reason: str = Field(min_length=3, max_length=300)


class ApproveRefund(BaseModel):
    model_config = Strict
    #: The transfer, mobile money or cheque number it went out as.
    paid_out_reference: str | None = Field(default=None, alias="paidOutReference", max_length=80)


class Decline(BaseModel):
    model_config = Strict
    reason: str = Field(min_length=3, max_length=300)


class AdjustmentOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    adjustment_number: str = Field(serialization_alias="adjustmentNumber")
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    invoice_number: str | None = Field(serialization_alias="invoiceNumber")
    adjustment_type: str = Field(serialization_alias="adjustmentType")
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    reason: str
    status: str
    requested_by_id: uuid.UUID = Field(serialization_alias="requestedById")
    requested_by_name: str = Field(serialization_alias="requestedByName")
    requested_at: dt.datetime = Field(serialization_alias="requestedAt")
    approved_by_name: str | None = Field(serialization_alias="approvedByName")
    approved_at: dt.datetime | None = Field(serialization_alias="approvedAt")
    rejected_by_name: str | None = Field(serialization_alias="rejectedByName")
    rejection_reason: str | None = Field(serialization_alias="rejectionReason")


class RequestAdjustment(BaseModel):
    """A credit (goodwill, a correction) or a write-off (a debt the school gives up).
    A charge is never an adjustment: it goes on a bill."""

    model_config = Strict
    student_id: uuid.UUID = Field(alias="studentId")
    adjustment_type: Literal["CREDIT", "WRITE_OFF"] = Field(alias="adjustmentType")
    amount_minor: Money = Field(alias="amountMinor", gt=0, le=100_000_000_00)
    #: The bill it is for; it pays that bill first. Needed for a write-off.
    invoice_id: uuid.UUID | None = Field(default=None, alias="invoiceId")
    reason: str = Field(min_length=3, max_length=300)

    @model_validator(mode="after")
    def _write_off_names_its_bill(self) -> "RequestAdjustment":
        if self.adjustment_type == "WRITE_OFF" and self.invoice_id is None:
            raise ValueError("Say which bill is being written off.")
        return self


class ReversePayment(BaseModel):
    """A bounced cheque, or a slip that was never paid in."""

    model_config = Strict
    reason: str = Field(min_length=3, max_length=300)


# ── Online payments (stage 3b) ──────────────────────────────────────────────


class InitiatePayment(BaseModel):
    """A parent paying a child's fees online. Leave the amount out to pay what is owed."""

    model_config = Strict
    student_ref: str = Field(alias="studentRef", min_length=4, max_length=64)
    amount_minor: Money | None = Field(default=None, alias="amountMinor", gt=0, le=100_000_000_00)
    channel: Literal["CARD", "MOBILE_MONEY", "ANY"] = "ANY"


class InitiatedOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    reference: str
    #: The gateway's hosted checkout. The browser goes there; card details never come here.
    authorization_url: str = Field(serialization_alias="authorizationUrl")
    access_code: str = Field(serialization_alias="accessCode")
    expires_at: dt.datetime = Field(serialization_alias="expiresAt")
    status: str


class PayerTransactionOut(BaseModel):
    """A payment as its payer follows it: no internal ids (E1)."""

    model_config = ConfigDict(populate_by_name=True)
    reference: str
    #: INITIATED, PENDING (e.g. waiting for a mobile money approval), SUCCEEDED,
    #: FAILED, ABANDONED, AMOUNT_MISMATCH (the school checks it), and so on.
    status: str
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    student_ref: str | None = Field(serialization_alias="studentRef")
    student_name: str | None = Field(serialization_alias="studentName")
    channel_used: str | None = Field(serialization_alias="channelUsed")
    card_brand: str | None = Field(serialization_alias="cardBrand")
    card_last4: str | None = Field(serialization_alias="cardLast4")
    receipt_number: str | None = Field(serialization_alias="receiptNumber")
    created_at: dt.datetime = Field(serialization_alias="createdAt")


class TransactionOut(BaseModel):
    """For the bursar: every online payment attempt, and what became of it."""

    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    reference: str
    status: str
    amount_minor: Money = Field(serialization_alias="amountMinor")
    currency: str
    student_id: uuid.UUID | None = Field(serialization_alias="studentId")
    student_name: str | None = Field(serialization_alias="studentName")
    admission_number: str | None = Field(serialization_alias="admissionNumber")
    initiated_by_name: str = Field(serialization_alias="initiatedByName")
    channel_used: str | None = Field(serialization_alias="channelUsed")
    gateway_message: str | None = Field(serialization_alias="gatewayMessage")
    failure_reason: str | None = Field(serialization_alias="failureReason")
    created_at: dt.datetime = Field(serialization_alias="createdAt")
    verified_at: dt.datetime | None = Field(serialization_alias="verifiedAt")


class WebhookReceived(BaseModel):
    """All a webhook is told: it arrived. Never whether it was believed."""

    received: bool


class SweepOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    checked: int
    settled: int
    abandoned: int
    webhooks: int
    refunds: int


PlannedLine.model_rebuild()
AccountOut.model_rebuild()
