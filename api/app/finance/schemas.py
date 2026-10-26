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


class PlannedBill(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    student_id: uuid.UUID = Field(serialization_alias="studentId")
    student_name: str = Field(serialization_alias="studentName")
    admission_number: str = Field(serialization_alias="admissionNumber")
    class_name: str | None = Field(serialization_alias="className")
    lines: list[PlannedLine]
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
    """Issues every draft bill for the term (or one class), all due on one date."""

    model_config = Strict
    academic_period_id: uuid.UUID = Field(alias="academicPeriodId")
    class_group_id: uuid.UUID | None = Field(default=None, alias="classGroupId")
    due_date: dt.date = Field(alias="dueDate")


class IssuedOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    issued: int
    total_minor: Money = Field(serialization_alias="totalMinor")


class VoidInvoice(BaseModel):
    model_config = Strict
    reason: str = Field(min_length=3, max_length=300)


class InvoiceLineOut(CamelModel):
    description: str
    category_name: str = Field(serialization_alias="categoryName")
    quantity: int
    unit_amount_minor: Money = Field(serialization_alias="unitAmountMinor")
    discount_minor: Money = Field(serialization_alias="discountMinor")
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
    collected_minor: Money = Field(serialization_alias="collectedMinor")
    outstanding_minor: Money = Field(serialization_alias="outstandingMinor")


class CollectionsOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    currency: str
    rows: list[CollectionRow]
    billed_minor: Money = Field(serialization_alias="billedMinor")
    collected_minor: Money = Field(serialization_alias="collectedMinor")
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
