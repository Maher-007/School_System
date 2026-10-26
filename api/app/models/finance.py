"""Fees, invoices, the ledger and payments — schema §19, stage 1.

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
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base
from app.models.base import created_at_column, pg_enum, updated_at_column, uuid_pk
from app.models.enums import (
    BoardingApplicability,
    FeeFrequency,
    InstalmentStatus,
    InvoiceStatus,
    InvoiceType,
    LedgerDirection,
    LedgerEntryType,
    PaymentMethod,
    PaymentSource,
    PaymentStatus,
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


class PaymentAllocation(Base):
    __tablename__ = "payment_allocations"

    id: Mapped[uuid.UUID] = uuid_pk()
    created_at: Mapped[dt.datetime] = created_at_column()
    updated_at: Mapped[dt.datetime] = updated_at_column()

    payment_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("payments.id"))
    invoice_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("invoices.id"))
    instalment_id: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    allocated_by: Mapped[uuid.UUID | None] = mapped_column(PGUUID(as_uuid=True))
    released_at: Mapped[dt.datetime | None] = mapped_column(DateTime(timezone=True))
    release_reason: Mapped[str | None] = mapped_column(Text)
