"""Fees, invoices, the ledger and payments — schema §19, stages 1 to 3b.

MONEY IS INTEGER MINOR UNITS (pesewas) PLUS A CURRENCY. No float is anywhere
near a balance.

THE LEDGER IS WRITTEN BY THE DATABASE AS MUCH AS BY US. Inserting an entry
names the account, the type, the direction and the amount; a trigger then
takes the account row's lock and fills in the entry number, the running
balance and the hash chain. Those columns are marked ``FetchedValue`` below:
this code never sends them, and could not make them disagree if it tried.

"Paid" is not typed in either. An invoice's amount paid and status are
recomputed by trigger from its live payment allocations.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import BigInteger, Boolean, Date, DateTime, FetchedValue, ForeignKey, Integer, LargeBinary, SmallInteger, Text
from sqlalchemy.dialects.postgresql import INET, JSONB, UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    AdjustmentType,
    ApprovalStatus,
    AwardStatus,
    BoardingApplicability,
    CalcMethod,
    DiscountKind,
    FeeFrequency,
    InstalmentStatus,
    InvoiceStatus,
    InvoiceType,
    LedgerDirection,
    LedgerEntryType,
    PaymentMethod,
    PaymentSource,
    PaymentPurpose,
    PaymentStatus,
    RefundStatus,
    RequestedChannel,
    TxnEventSource,
    TxnStatus,
    WebhookProcessingStatus,
)


class FeeCategory(Base):
    __tablename__ = "fee_categories"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    code: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)


class FeeItem(Base):
    """The price list. Applies to a pupil when every set targeting column matches."""

    __tablename__ = "fee_items"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    fee_category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_categories.id"))
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text, default="GHS")
    frequency: Mapped[FeeFrequency] = mapped_column(pg_enum(FeeFrequency, "fee_frequency"))

    academic_year_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    academic_period_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    level_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    year_group_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    programme_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    class_group_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    boarding_applicability: Mapped[BoardingApplicability] = mapped_column(
        pg_enum(BoardingApplicability, "boarding_applicability"), default=BoardingApplicability.ALL
    )
    new_students_only: Mapped[bool] = mapped_column(Boolean, default=False)
    is_mandatory: Mapped[bool] = mapped_column(Boolean)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

    created_by: Mapped[uuid.UUID] = mapped_column(PGUUID(as_uuid=True))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))


class FeeAccount(Base):
    """One per pupil. balance = debits - credits: positive owes, negative is credit."""

    __tablename__ = "fee_accounts"
    # The database fills columns in on insert; read them back with RETURNING.
    __mapper_args__ = {"eager_defaults": True}

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    currency: Mapped[str] = mapped_column(Text, default="GHS")
    # Kept by the posting trigger: never written from here.
    balance_minor: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    last_entry_number: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    last_entry_hash: Mapped[bytes | None] = mapped_column(LargeBinary, server_default=FetchedValue())
    status: Mapped[str] = mapped_column(Text, default="ACTIVE")
    version: Mapped[int] = mapped_column(Integer, server_default=FetchedValue())


class Invoice(Base):
    __tablename__ = "invoices"
    # The database fills columns in on insert; read them back with RETURNING.
    __mapper_args__ = {"eager_defaults": True}

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    invoice_number: Mapped[str | None] = mapped_column(Text)
    fee_account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_accounts.id"))
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    academic_period_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    invoice_type: Mapped[InvoiceType] = mapped_column(pg_enum(InvoiceType, "invoice_type"))
    status: Mapped[InvoiceStatus] = mapped_column(
        pg_enum(InvoiceStatus, "invoice_status"), default=InvoiceStatus.DRAFT
    )
    issue_date: Mapped[dt.date | None] = mapped_column(Date)
    due_date: Mapped[dt.date | None] = mapped_column(Date)
    currency: Mapped[str] = mapped_column(Text)
    subtotal_minor: Mapped[int] = mapped_column(BigInteger)
    discount_minor: Mapped[int] = mapped_column(BigInteger, default=0)
    total_minor: Mapped[int] = mapped_column(BigInteger)
    # Recomputed by trigger from live allocations.
    amount_paid_minor: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    issued_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    issued_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    voided_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    voided_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    void_reason: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str | None] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer, server_default=FetchedValue())


class InvoiceLine(Base):
    __tablename__ = "invoice_lines"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoices.id"))
    fee_item_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    fee_category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_categories.id"))
    description: Mapped[str] = mapped_column(Text)
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    unit_amount_minor: Mapped[int] = mapped_column(BigInteger)
    gross_amount_minor: Mapped[int] = mapped_column(BigInteger)
    discount_minor: Mapped[int] = mapped_column(BigInteger, default=0)
    net_amount_minor: Mapped[int] = mapped_column(BigInteger)
    is_mandatory: Mapped[bool] = mapped_column(Boolean)
    is_opted_in: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(SmallInteger, default=0)


class InvoiceInstalment(Base):
    __tablename__ = "invoice_instalments"
    # The database fills columns in on insert; read them back with RETURNING.
    __mapper_args__ = {"eager_defaults": True}

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoices.id"))
    sequence: Mapped[int] = mapped_column(SmallInteger)
    due_date: Mapped[dt.date] = mapped_column(Date)
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    amount_paid_minor: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    status: Mapped[InstalmentStatus] = mapped_column(
        pg_enum(InstalmentStatus, "instalment_status"), server_default=FetchedValue()
    )


class LedgerEntry(Base):
    """APPEND-ONLY. Number, balance and hash are filled in by the posting trigger."""

    __tablename__ = "ledger_entries"
    # The database fills columns in on insert; read them back with RETURNING.
    __mapper_args__ = {"eager_defaults": True}

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    fee_account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_accounts.id"))
    entry_number: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    entry_type: Mapped[LedgerEntryType] = mapped_column(pg_enum(LedgerEntryType, "ledger_entry_type"))
    direction: Mapped[LedgerDirection] = mapped_column(pg_enum(LedgerDirection, "ledger_direction"))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text)
    balance_after_minor: Mapped[int] = mapped_column(BigInteger, server_default=FetchedValue())
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    invoice_line_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    payment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    refund_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    adjustment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    reverses_entry_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    description: Mapped[str] = mapped_column(Text)
    effective_date: Mapped[dt.date] = mapped_column(Date)
    created_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    prev_hash: Mapped[bytes | None] = mapped_column(LargeBinary, server_default=FetchedValue())
    entry_hash: Mapped[bytes] = mapped_column(LargeBinary, server_default=FetchedValue())


class Payment(Base):
    __tablename__ = "payments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    receipt_number: Mapped[str] = mapped_column(Text)
    fee_account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_accounts.id"))
    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    payer_user_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    payer_name: Mapped[str] = mapped_column(Text)
    source: Mapped[PaymentSource] = mapped_column(pg_enum(PaymentSource, "payment_source"))
    method: Mapped[PaymentMethod] = mapped_column(pg_enum(PaymentMethod, "payment_method"))
    channel_detail: Mapped[str | None] = mapped_column(Text)
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text)
    paid_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    payment_transaction_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    offline_reference: Mapped[str | None] = mapped_column(Text)
    offline_evidence_file_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    recorded_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    status: Mapped[PaymentStatus] = mapped_column(
        pg_enum(PaymentStatus, "payment_status"), default=PaymentStatus.CONFIRMED
    )
    receipt_file_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    notes: Mapped[str | None] = mapped_column(Text)
    #: A bounced cheque: the payment stays on record, REVERSED (final, by trigger).
    reversed_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    reversed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    reversal_reason: Mapped[str | None] = mapped_column(Text)


class PaymentAllocation(Base):
    __tablename__ = "payment_allocations"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    #: Exactly one of these two (CHECK): money, or an approved credit or write-off.
    payment_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("payments.id"))
    adjustment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoices.id"))
    instalment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    allocated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    released_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    release_reason: Mapped[str | None] = mapped_column(Text)


# ── Stage 2: discounts, scholarships and instalment plans ──────────────────


class DiscountScheme(Base):
    """What a discount is worth. Fixed once made (trigger): a new value is a new scheme."""

    __tablename__ = "discount_schemes"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    name: Mapped[str] = mapped_column(Text)
    kind: Mapped[DiscountKind] = mapped_column(pg_enum(DiscountKind, "discount_kind"))
    calc_method: Mapped[CalcMethod] = mapped_column(pg_enum(CalcMethod, "calc_method"))
    percent_bp: Mapped[int | None] = mapped_column(Integer)
    fixed_amount_minor: Mapped[int | None] = mapped_column(BigInteger)
    max_amount_minor: Mapped[int | None] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text, default="GHS")
    sponsor_name: Mapped[str | None] = mapped_column(Text)
    requires_approval: Mapped[bool] = mapped_column(Boolean, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


class DiscountSchemeCategory(Base):
    """The categories a scheme covers. None: every category."""

    __tablename__ = "discount_scheme_categories"

    discount_scheme_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("discount_schemes.id"), primary_key=True)
    fee_category_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_categories.id"), primary_key=True)


class StudentDiscountAward(Base):
    """A scheme for one pupil, asked for by one person and approved by another (A31)."""

    __tablename__ = "student_discount_awards"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    student_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("students.id"))
    discount_scheme_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("discount_schemes.id"))
    valid_from_period_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("academic_periods.id"))
    valid_to_period_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("academic_periods.id"))
    override_percent_bp: Mapped[int | None] = mapped_column(Integer)
    override_amount_minor: Mapped[int | None] = mapped_column(BigInteger)
    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[AwardStatus] = mapped_column(pg_enum(AwardStatus, "award_status"), default=AwardStatus.PENDING)
    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    approved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    revoke_reason: Mapped[str | None] = mapped_column(Text)


class InvoiceLineDiscount(Base):
    """What one award took off one line. Their sum is the line's discount (deferred trigger)."""

    __tablename__ = "invoice_line_discounts"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    invoice_line_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoice_lines.id"))
    student_discount_award_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("student_discount_awards.id"))
    amount_minor: Mapped[int] = mapped_column(BigInteger)


class InstalmentPlanTemplate(Base):
    """Splits: [{"percentBp": 5000, "dueOffsetDays": 0}, ...], 10000 in all (CHECK)."""

    __tablename__ = "instalment_plan_templates"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    name: Mapped[str] = mapped_column(Text)
    level_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("levels.id"))
    splits: Mapped[list] = mapped_column(JSONB)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))


# ── Stage 3a: refunds, credits and write-offs ───────────────────────────────


class Refund(Base):
    """Money handed back from a payment. Two people (A31); never more than was paid (trigger)."""

    __tablename__ = "refunds"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    refund_number: Mapped[str] = mapped_column(Text)
    payment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("payments.id"))
    fee_account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_accounts.id"))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text)
    method: Mapped[PaymentMethod] = mapped_column(pg_enum(PaymentMethod, "payment_method"))
    status: Mapped[RefundStatus] = mapped_column(pg_enum(RefundStatus, "refund_status"), default=RefundStatus.REQUESTED)
    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    approved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejected_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    rejected_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejection_reason: Mapped[str | None] = mapped_column(Text)
    paid_out_reference: Mapped[str | None] = mapped_column(Text)
    provider_refund_reference: Mapped[str | None] = mapped_column(Text)
    processed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    failure_reason: Mapped[str | None] = mapped_column(Text)


class AccountAdjustment(Base):
    """A credit or write-off. Once approved it pays bills the way money does."""

    __tablename__ = "account_adjustments"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    adjustment_number: Mapped[str] = mapped_column(Text)
    fee_account_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("fee_accounts.id"))
    invoice_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("invoices.id"))
    adjustment_type: Mapped[AdjustmentType] = mapped_column(pg_enum(AdjustmentType, "adjustment_type"))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text)
    status: Mapped[ApprovalStatus] = mapped_column(pg_enum(ApprovalStatus, "approval_status"), default=ApprovalStatus.PENDING)
    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    approved_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    approved_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejected_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    rejected_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    rejection_reason: Mapped[str | None] = mapped_column(Text)


# ── Stage 3b: online payments ───────────────────────────────────────────────


class PaymentTransaction(Base):
    """One checkout attempt with the gateway. Settled only by our verify call."""

    __tablename__ = "payment_transactions"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    reference: Mapped[str] = mapped_column(Text)
    idempotency_key: Mapped[str] = mapped_column(Text)
    initiated_by_user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    provider: Mapped[str] = mapped_column(Text, default="PAYSTACK")
    purpose: Mapped[PaymentPurpose] = mapped_column(pg_enum(PaymentPurpose, "payment_purpose"), default=PaymentPurpose.FEES)
    fee_account_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("fee_accounts.id"))
    student_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("students.id"))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(Text)
    channel_requested: Mapped[RequestedChannel] = mapped_column(
        pg_enum(RequestedChannel, "requested_channel"), default=RequestedChannel.ANY
    )
    status: Mapped[TxnStatus] = mapped_column(pg_enum(TxnStatus, "txn_status"), default=TxnStatus.INITIATED)
    provider_transaction_id: Mapped[str | None] = mapped_column(Text)
    authorization_url: Mapped[str | None] = mapped_column(Text)
    access_code: Mapped[str | None] = mapped_column(Text)
    channel_used: Mapped[str | None] = mapped_column(Text)
    card_brand: Mapped[str | None] = mapped_column(Text)
    #: The only card data stored (CHECK: four digits).
    card_last4: Mapped[str | None] = mapped_column(Text)
    momo_provider: Mapped[str | None] = mapped_column(Text)
    momo_number_masked: Mapped[str | None] = mapped_column(Text)
    gateway_fee_minor: Mapped[int | None] = mapped_column(BigInteger)
    gateway_message: Mapped[str | None] = mapped_column(Text)
    failure_reason: Mapped[str | None] = mapped_column(Text)
    expires_at: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))
    verified_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    succeeded_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    client_ip: Mapped[str | None] = mapped_column(INET)
    user_agent: Mapped[str | None] = mapped_column(Text)


class PaymentTransactionEvent(Base):
    """APPEND-ONLY. A status change and what caused it."""

    __tablename__ = "payment_transaction_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()

    payment_transaction_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("payment_transactions.id"))
    from_status: Mapped[TxnStatus | None] = mapped_column(pg_enum(TxnStatus, "txn_status"))
    to_status: Mapped[TxnStatus] = mapped_column(pg_enum(TxnStatus, "txn_status"))
    source: Mapped[TxnEventSource] = mapped_column(pg_enum(TxnEventSource, "txn_event_source"))
    webhook_event_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    detail: Mapped[dict | None] = mapped_column(JSONB)


class WebhookEvent(Base):
    """Every delivery, stored before processing. A bad signature is kept, never processed."""

    __tablename__ = "webhook_events"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    provider: Mapped[str] = mapped_column(Text)
    dedupe_key: Mapped[str] = mapped_column(Text)
    event_type: Mapped[str | None] = mapped_column(Text)
    signature_valid: Mapped[bool] = mapped_column(Boolean)
    source_ip: Mapped[str | None] = mapped_column(INET)
    headers: Mapped[dict | None] = mapped_column(JSONB)
    payload: Mapped[dict | None] = mapped_column(JSONB)
    processing_status: Mapped[WebhookProcessingStatus] = mapped_column(
        pg_enum(WebhookProcessingStatus, "webhook_processing_status"), default=WebhookProcessingStatus.RECEIVED
    )
    attempts: Mapped[int] = mapped_column(SmallInteger, default=0)
    processed_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    processing_error: Mapped[str | None] = mapped_column(Text)
