-- ─────────────────────────────────────────────────────────────────────────────
-- Fees, invoicing, the ledger and offline payments: stage 1 of schema §19
--
-- Discounts, instalment plans, gateway payments, refunds and adjustments come
-- in later stages; the ledger already has columns for the last two.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "fee_frequency" AS ENUM ('PER_PERIOD', 'PER_YEAR', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "boarding_applicability" AS ENUM ('ALL', 'BOARDERS', 'DAY_STUDENTS');

-- CreateEnum
CREATE TYPE "invoice_type" AS ENUM ('PERIOD', 'SUPPLEMENTARY', 'ADMISSION');

-- CreateEnum
CREATE TYPE "invoice_status" AS ENUM ('DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "instalment_status" AS ENUM ('PENDING', 'PARTIALLY_PAID', 'PAID', 'WAIVED');

-- CreateEnum
CREATE TYPE "ledger_entry_type" AS ENUM ('INVOICE_CHARGE', 'DISCOUNT_CREDIT', 'PAYMENT', 'REFUND', 'PAYMENT_REVERSAL', 'INVOICE_VOID', 'ADJUSTMENT_DEBIT', 'ADJUSTMENT_CREDIT', 'WRITE_OFF');

-- CreateEnum
CREATE TYPE "ledger_direction" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "payment_method" AS ENUM ('CARD', 'MOBILE_MONEY', 'BANK_TRANSFER', 'CASH', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "payment_source" AS ENUM ('GATEWAY', 'OFFLINE');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('CONFIRMED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'REVERSED');

-- CreateTable
CREATE TABLE "fee_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "fee_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "fee_category_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'GHS',
    "frequency" "fee_frequency" NOT NULL,
    "academic_year_id" UUID,
    "academic_period_id" UUID,
    "level_id" UUID,
    "year_group_id" UUID,
    "programme_id" UUID,
    "class_group_id" UUID,
    "boarding_applicability" "boarding_applicability" NOT NULL DEFAULT 'ALL',
    "new_students_only" BOOLEAN NOT NULL DEFAULT false,
    "is_mandatory" BOOLEAN NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "approved_by" UUID,

    CONSTRAINT "fee_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "student_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'GHS',
    "balance_minor" BIGINT NOT NULL DEFAULT 0,
    "last_entry_number" BIGINT NOT NULL DEFAULT 0,
    "last_entry_hash" BYTEA,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "fee_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "invoice_number" TEXT,
    "fee_account_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "academic_period_id" UUID,
    "invoice_type" "invoice_type" NOT NULL,
    "status" "invoice_status" NOT NULL DEFAULT 'DRAFT',
    "issue_date" DATE,
    "due_date" DATE,
    "currency" CHAR(3) NOT NULL,
    "subtotal_minor" BIGINT NOT NULL,
    "discount_minor" BIGINT NOT NULL DEFAULT 0,
    "total_minor" BIGINT NOT NULL,
    "amount_paid_minor" BIGINT NOT NULL DEFAULT 0,
    "issued_by" UUID,
    "issued_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "voided_at" TIMESTAMPTZ(6),
    "void_reason" TEXT,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "invoice_id" UUID NOT NULL,
    "fee_item_id" UUID,
    "fee_category_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_amount_minor" BIGINT NOT NULL,
    "gross_amount_minor" BIGINT NOT NULL,
    "discount_minor" BIGINT NOT NULL DEFAULT 0,
    "net_amount_minor" BIGINT NOT NULL,
    "is_mandatory" BOOLEAN NOT NULL,
    "is_opted_in" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_instalments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "invoice_id" UUID NOT NULL,
    "sequence" SMALLINT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "amount_paid_minor" BIGINT NOT NULL DEFAULT 0,
    "status" "instalment_status" NOT NULL DEFAULT 'PENDING',

    CONSTRAINT "invoice_instalments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fee_account_id" UUID NOT NULL,
    "entry_number" BIGINT NOT NULL,
    "entry_type" "ledger_entry_type" NOT NULL,
    "direction" "ledger_direction" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "balance_after_minor" BIGINT NOT NULL,
    "invoice_id" UUID,
    "invoice_line_id" UUID,
    "payment_id" UUID,
    "refund_id" UUID,
    "adjustment_id" UUID,
    "reverses_entry_id" UUID,
    "description" TEXT NOT NULL,
    "effective_date" DATE NOT NULL,
    "created_by" UUID,
    "prev_hash" BYTEA,
    "entry_hash" BYTEA NOT NULL,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "receipt_number" TEXT NOT NULL,
    "fee_account_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "payer_user_id" UUID,
    "payer_name" TEXT NOT NULL,
    "source" "payment_source" NOT NULL,
    "method" "payment_method" NOT NULL,
    "channel_detail" TEXT,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "paid_at" TIMESTAMPTZ(6) NOT NULL,
    "payment_transaction_id" UUID,
    "offline_reference" TEXT,
    "offline_evidence_file_id" UUID,
    "recorded_by" UUID,
    "status" "payment_status" NOT NULL DEFAULT 'CONFIRMED',
    "receipt_file_id" UUID,
    "notes" TEXT,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "payment_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "instalment_id" UUID,
    "amount_minor" BIGINT NOT NULL,
    "allocated_by" UUID,
    "released_at" TIMESTAMPTZ(6),
    "release_reason" TEXT,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_sequences" (
    "key" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "next_value" BIGINT NOT NULL,
    "padding" SMALLINT NOT NULL DEFAULT 6,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "number_sequences_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "fee_categories_code_key" ON "fee_categories"("code");

-- CreateIndex
CREATE INDEX "fee_items_academic_period_id_level_id_idx" ON "fee_items"("academic_period_id", "level_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_accounts_student_id_key" ON "fee_accounts"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_invoice_number_key" ON "invoices"("invoice_number");

-- CreateIndex
CREATE INDEX "invoices_status_due_date_idx" ON "invoices"("status", "due_date");

-- CreateIndex
CREATE INDEX "invoices_fee_account_id_created_at_idx" ON "invoices"("fee_account_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "invoices_academic_period_id_status_idx" ON "invoices"("academic_period_id", "status");

-- CreateIndex
CREATE INDEX "invoice_lines_invoice_id_idx" ON "invoice_lines"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_instalments_invoice_id_sequence_key" ON "invoice_instalments"("invoice_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_reverses_entry_id_key" ON "ledger_entries"("reverses_entry_id");

-- CreateIndex
CREATE INDEX "ledger_entries_invoice_id_idx" ON "ledger_entries"("invoice_id");

-- CreateIndex
CREATE INDEX "ledger_entries_payment_id_idx" ON "ledger_entries"("payment_id");

-- CreateIndex
CREATE INDEX "ledger_entries_fee_account_id_created_at_idx" ON "ledger_entries"("fee_account_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_fee_account_id_entry_number_key" ON "ledger_entries"("fee_account_id", "entry_number");

-- CreateIndex
CREATE UNIQUE INDEX "payments_receipt_number_key" ON "payments"("receipt_number");

-- CreateIndex
CREATE UNIQUE INDEX "payments_payment_transaction_id_key" ON "payments"("payment_transaction_id");

-- CreateIndex
CREATE INDEX "payments_fee_account_id_paid_at_idx" ON "payments"("fee_account_id", "paid_at" DESC);

-- CreateIndex
CREATE INDEX "payments_paid_at_idx" ON "payments"("paid_at");

-- CreateIndex
CREATE INDEX "payment_allocations_payment_id_idx" ON "payment_allocations"("payment_id");

-- CreateIndex
CREATE INDEX "payment_allocations_invoice_id_idx" ON "payment_allocations"("invoice_id");

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_fee_category_id_fkey" FOREIGN KEY ("fee_category_id") REFERENCES "fee_categories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_academic_year_id_fkey" FOREIGN KEY ("academic_year_id") REFERENCES "academic_years"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_level_id_fkey" FOREIGN KEY ("level_id") REFERENCES "levels"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_year_group_id_fkey" FOREIGN KEY ("year_group_id") REFERENCES "year_groups"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_programme_id_fkey" FOREIGN KEY ("programme_id") REFERENCES "programmes"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_class_group_id_fkey" FOREIGN KEY ("class_group_id") REFERENCES "class_groups"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_items" ADD CONSTRAINT "fee_items_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fee_accounts" ADD CONSTRAINT "fee_accounts_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_academic_period_id_fkey" FOREIGN KEY ("academic_period_id") REFERENCES "academic_periods"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_by_fkey" FOREIGN KEY ("issued_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_voided_by_fkey" FOREIGN KEY ("voided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_fee_item_id_fkey" FOREIGN KEY ("fee_item_id") REFERENCES "fee_items"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_fee_category_id_fkey" FOREIGN KEY ("fee_category_id") REFERENCES "fee_categories"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_instalments" ADD CONSTRAINT "invoice_instalments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_invoice_line_id_fkey" FOREIGN KEY ("invoice_line_id") REFERENCES "invoice_lines"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "ledger_entries"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_payer_user_id_fkey" FOREIGN KEY ("payer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_instalment_id_fkey" FOREIGN KEY ("instalment_id") REFERENCES "invoice_instalments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_allocated_by_fkey" FOREIGN KEY ("allocated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ═════════════════════════════════════════════════════════════════════════════
-- The rules the tables above must keep (schema §19, §3.2)
-- ═════════════════════════════════════════════════════════════════════════════

-- ── Money ────────────────────────────────────────────────────────────────────
-- Integer minor units and a currency, everywhere. No amount below zero where
-- a negative one would be a sign error rather than a meaning.

ALTER TABLE "fee_items" ADD CONSTRAINT fee_items_amount_not_negative CHECK (amount_minor >= 0);
ALTER TABLE "fee_items" ADD CONSTRAINT fee_items_currency_code CHECK (currency ~ '^[A-Z]{3}$');
CREATE INDEX fee_items_active_by_period ON "fee_items" (academic_period_id, level_id) WHERE is_active;

ALTER TABLE "fee_accounts" ADD CONSTRAINT fee_accounts_status CHECK (status IN ('ACTIVE', 'CLOSED'));
ALTER TABLE "fee_accounts" ADD CONSTRAINT fee_accounts_currency_code CHECK (currency ~ '^[A-Z]{3}$');
-- The defaulters list reads this.
CREATE INDEX fee_accounts_owing ON "fee_accounts" (balance_minor) WHERE balance_minor > 0;

ALTER TABLE "invoices" ADD CONSTRAINT invoices_amounts CHECK (
  subtotal_minor >= 0 AND discount_minor >= 0
  AND total_minor = subtotal_minor - discount_minor AND total_minor >= 0
  AND amount_paid_minor >= 0 AND amount_paid_minor <= total_minor
);
-- An issued invoice has its number and its dates. A draft has neither, so
-- discarding a draft leaves no hole in the numbering.
ALTER TABLE "invoices" ADD CONSTRAINT invoices_issued_is_complete CHECK (
  status = 'DRAFT'
  OR (invoice_number IS NOT NULL AND issue_date IS NOT NULL AND due_date IS NOT NULL
      AND issued_by IS NOT NULL AND issued_at IS NOT NULL)
);
ALTER TABLE "invoices" ADD CONSTRAINT invoices_void_has_reason CHECK (
  status <> 'VOID' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL AND voided_at IS NOT NULL)
);
-- One term bill per pupil per term.
CREATE UNIQUE INDEX invoices_one_period_bill
  ON "invoices" (student_id, academic_period_id)
  WHERE invoice_type = 'PERIOD' AND status <> 'VOID';

ALTER TABLE "invoice_lines" ADD CONSTRAINT invoice_lines_amounts CHECK (
  quantity > 0 AND unit_amount_minor >= 0
  AND gross_amount_minor = quantity * unit_amount_minor
  AND discount_minor >= 0
  AND net_amount_minor = gross_amount_minor - discount_minor AND net_amount_minor >= 0
);
-- A discount only on what is actually charged.
ALTER TABLE "invoice_lines" ADD CONSTRAINT invoice_lines_discount_only_if_charged
  CHECK (is_mandatory OR is_opted_in OR discount_minor = 0);

ALTER TABLE "invoice_instalments" ADD CONSTRAINT invoice_instalments_amounts
  CHECK (amount_minor > 0 AND amount_paid_minor >= 0 AND amount_paid_minor <= amount_minor);
CREATE INDEX invoice_instalments_open_by_due
  ON "invoice_instalments" (due_date) WHERE status IN ('PENDING', 'PARTIALLY_PAID');

ALTER TABLE "payments" ADD CONSTRAINT payments_amount_positive CHECK (amount_minor > 0);
ALTER TABLE "payments" ADD CONSTRAINT payments_gateway_has_transaction
  CHECK ((source = 'GATEWAY') = (payment_transaction_id IS NOT NULL));
-- Somebody's name is on every offline payment.
ALTER TABLE "payments" ADD CONSTRAINT payments_offline_has_recorder
  CHECK (source <> 'OFFLINE' OR recorded_by IS NOT NULL);
-- The same bank slip or teller number cannot be recorded twice.
CREATE UNIQUE INDEX payments_offline_reference_once
  ON "payments" (method, offline_reference)
  WHERE source = 'OFFLINE' AND offline_reference IS NOT NULL;

ALTER TABLE "payment_allocations" ADD CONSTRAINT payment_allocations_amount_positive CHECK (amount_minor > 0);
ALTER TABLE "payment_allocations" ADD CONSTRAINT payment_allocations_release_has_reason
  CHECK (released_at IS NULL OR release_reason IS NOT NULL);
CREATE INDEX payment_allocations_active_by_invoice
  ON "payment_allocations" (invoice_id) WHERE released_at IS NULL;

-- ── The ledger ───────────────────────────────────────────────────────────────

ALTER TABLE "ledger_entries" ADD CONSTRAINT ledger_entries_amount_positive CHECK (amount_minor > 0);
-- Each kind of entry moves money one way only.
ALTER TABLE "ledger_entries" ADD CONSTRAINT ledger_entries_direction_matches_type CHECK (
  (entry_type IN ('INVOICE_CHARGE', 'REFUND', 'PAYMENT_REVERSAL', 'ADJUSTMENT_DEBIT') AND direction = 'DEBIT')
  OR (entry_type IN ('DISCOUNT_CREDIT', 'PAYMENT', 'INVOICE_VOID', 'ADJUSTMENT_CREDIT', 'WRITE_OFF') AND direction = 'CREDIT')
);
-- A payment credits the ledger exactly once.
CREATE UNIQUE INDEX ledger_entries_one_per_payment
  ON "ledger_entries" (payment_id) WHERE entry_type = 'PAYMENT';

-- APPEND-ONLY. A ledger that can be edited is a story, not a record.
CREATE TRIGGER ledger_entries_append_only
  BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- POSTING. Whatever the inserting code sends for the number, the running
-- balance and the hashes is replaced here, under a lock on the account row,
-- so entries for one account are serialised and can never disagree with it:
--
--   entry_number  = previous + 1
--   balance_after = previous balance + amount (DEBIT) or - amount (CREDIT)
--   entry_hash    = sha256(prev_hash || the entry, canonically)
--
-- Changing any past entry would change its hash and break every later one;
-- the reconciliation check recomputes the chain to prove it has not happened.
CREATE OR REPLACE FUNCTION post_ledger_entry()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_account fee_accounts;
  v_balance bigint;
BEGIN
  SELECT * INTO v_account FROM fee_accounts WHERE id = NEW.fee_account_id FOR UPDATE;
  IF v_account.id IS NULL THEN
    RAISE EXCEPTION 'No fee account %', NEW.fee_account_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.currency <> v_account.currency THEN
    RAISE EXCEPTION 'This account is in %, not %', v_account.currency, NEW.currency
      USING ERRCODE = 'check_violation';
  END IF;

  v_balance := v_account.balance_minor
             + CASE WHEN NEW.direction = 'DEBIT' THEN NEW.amount_minor ELSE -NEW.amount_minor END;

  NEW.entry_number := v_account.last_entry_number + 1;
  NEW.balance_after_minor := v_balance;
  NEW.prev_hash := v_account.last_entry_hash;
  NEW.entry_hash := digest(
    coalesce(NEW.prev_hash, ''::bytea) || convert_to(ledger_entry_canonical(NEW), 'UTF8'),
    'sha256'
  );

  UPDATE fee_accounts
     SET balance_minor = v_balance,
         last_entry_number = NEW.entry_number,
         last_entry_hash = NEW.entry_hash,
         version = version + 1,
         updated_at = now()
   WHERE id = v_account.id;
  RETURN NEW;
END;
$$;

-- The entry as hashed. Shared with the reconciliation check, which must hash
-- exactly the same text to verify the chain.
CREATE OR REPLACE FUNCTION ledger_entry_canonical(e ledger_entries)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT concat_ws('|',
    e.fee_account_id, e.entry_number, e.entry_type, e.direction, e.amount_minor, e.currency,
    e.balance_after_minor, coalesce(e.invoice_id::text, ''), coalesce(e.invoice_line_id::text, ''),
    coalesce(e.payment_id::text, ''), coalesce(e.refund_id::text, ''),
    coalesce(e.adjustment_id::text, ''), coalesce(e.reverses_entry_id::text, ''),
    e.description, e.effective_date, coalesce(e.created_by::text, ''),
    to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
$$;

CREATE TRIGGER ledger_entries_post
  BEFORE INSERT ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION post_ledger_entry();

-- ── Fee items ────────────────────────────────────────────────────────────────

-- A price on an issued bill is history. Changing it would make the item say
-- something different from the bills that quote it: a new price is a new item.
CREATE OR REPLACE FUNCTION fee_item_amount_is_frozen_once_billed()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (NEW.amount_minor, NEW.currency) IS DISTINCT FROM (OLD.amount_minor, OLD.currency)
     AND EXISTS (
       SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
        WHERE l.fee_item_id = OLD.id AND i.status <> 'DRAFT'
     ) THEN
    RAISE EXCEPTION
      'This fee is on issued bills, so its amount cannot change. Make a new fee item with the new amount.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER fee_items_amount_frozen
  BEFORE UPDATE ON "fee_items"
  FOR EACH ROW EXECUTE FUNCTION fee_item_amount_is_frozen_once_billed();

-- ── Invoices: frozen once issued ─────────────────────────────────────────────

-- After issue, only what payments and voiding legitimately change may change:
-- the amount paid, the status that follows from it, and the void details.
-- Everything a parent was billed stays exactly as billed.
CREATE OR REPLACE FUNCTION invoice_is_frozen_once_issued()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'An issued invoice cannot be deleted. Void it instead.'
        USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'A void invoice cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.invoice_number, NEW.fee_account_id, NEW.student_id, NEW.academic_period_id, NEW.invoice_type,
      NEW.issue_date, NEW.due_date, NEW.currency, NEW.subtotal_minor, NEW.discount_minor, NEW.total_minor,
      NEW.issued_by, NEW.issued_at)
     IS DISTINCT FROM
     (OLD.invoice_number, OLD.fee_account_id, OLD.student_id, OLD.academic_period_id, OLD.invoice_type,
      OLD.issue_date, OLD.due_date, OLD.currency, OLD.subtotal_minor, OLD.discount_minor, OLD.total_minor,
      OLD.issued_by, OLD.issued_at) THEN
    RAISE EXCEPTION
      'This invoice has been issued, so what it bills cannot change. Use a supplementary invoice or an approved adjustment.'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'DRAFT' THEN
    RAISE EXCEPTION 'An issued invoice cannot go back to draft' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invoices_frozen_once_issued
  BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION invoice_is_frozen_once_issued();

-- Lines belong to the bill as issued. Rebuilt freely while DRAFT; not at all after.
CREATE OR REPLACE FUNCTION invoice_line_only_while_draft()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status invoice_status;
BEGIN
  SELECT status INTO v_status FROM invoices
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
  -- Null: the invoice is going in this same statement (a draft, by the rule above).
  IF v_status IS NULL OR v_status = 'DRAFT' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'This invoice has been issued, so its lines cannot change'
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER invoice_lines_only_while_draft
  BEFORE INSERT OR UPDATE OR DELETE ON "invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION invoice_line_only_while_draft();

-- The instalments of an issued invoice add up to it, checked at commit so
-- they can be written one at a time.
CREATE OR REPLACE FUNCTION assert_instalments_total_invoice()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice_id uuid;
  v_invoice    invoices;
  v_sum        bigint;
BEGIN
  -- Separate branches: each names only fields its own table has.
  IF TG_TABLE_NAME = 'invoices' THEN
    v_invoice_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_invoice_id := OLD.invoice_id;
  ELSE
    v_invoice_id := NEW.invoice_id;
  END IF;
  SELECT * INTO v_invoice FROM invoices WHERE id = v_invoice_id;
  IF v_invoice.id IS NULL OR v_invoice.status IN ('DRAFT', 'VOID') OR v_invoice.total_minor = 0 THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO v_sum FROM invoice_instalments WHERE invoice_id = v_invoice.id;
  IF v_sum <> v_invoice.total_minor THEN
    RAISE EXCEPTION 'The instalments of invoice % come to %, not its total of %',
      v_invoice.invoice_number, v_sum, v_invoice.total_minor
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER invoice_instalments_total
  AFTER INSERT OR UPDATE OR DELETE ON "invoice_instalments"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_instalments_total_invoice();

CREATE CONSTRAINT TRIGGER invoices_instalments_total
  AFTER INSERT OR UPDATE ON "invoices"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_instalments_total_invoice();

-- ── Payments ─────────────────────────────────────────────────────────────────

-- What was received, when, from whom and how never changes, and a payment is
-- never deleted. Only its status moves, as refunds come in a later stage.
CREATE OR REPLACE FUNCTION payment_is_a_record()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A payment is part of the record and cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.receipt_number, NEW.fee_account_id, NEW.student_id, NEW.source, NEW.method,
      NEW.amount_minor, NEW.currency, NEW.paid_at, NEW.offline_reference, NEW.recorded_by,
      NEW.payment_transaction_id)
     IS DISTINCT FROM
     (OLD.receipt_number, OLD.fee_account_id, OLD.student_id, OLD.source, OLD.method,
      OLD.amount_minor, OLD.currency, OLD.paid_at, OLD.offline_reference, OLD.recorded_by,
      OLD.payment_transaction_id) THEN
    RAISE EXCEPTION 'A recorded payment cannot be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_are_records
  BEFORE UPDATE OR DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payment_is_a_record();

-- ── Allocations: what was paid for ───────────────────────────────────────────

-- Never more than the payment, the invoice or the instalment. Checked under
-- locks on all three, so two allocations racing cannot both squeeze in.
CREATE OR REPLACE FUNCTION assert_allocation_fits()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_payment    payments;
  v_invoice    invoices;
  v_instalment invoice_instalments;
  v_used       bigint;
BEGIN
  IF NEW.released_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'A released allocation stays released' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.payment_id, NEW.invoice_id, NEW.instalment_id, NEW.amount_minor)
                          IS DISTINCT FROM (OLD.payment_id, OLD.invoice_id, OLD.instalment_id, OLD.amount_minor) THEN
    RAISE EXCEPTION 'An allocation is released, never edited' USING ERRCODE = 'restrict_violation';
  END IF;

  SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT * INTO v_invoice FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF v_invoice.status IN ('DRAFT', 'VOID') THEN
    RAISE EXCEPTION 'Only an issued invoice can be paid' USING ERRCODE = 'check_violation';
  END IF;
  IF v_invoice.fee_account_id <> v_payment.fee_account_id THEN
    RAISE EXCEPTION 'That payment belongs to a different pupil''s account'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(sum(amount_minor), 0) INTO v_used FROM payment_allocations
   WHERE payment_id = NEW.payment_id AND released_at IS NULL AND id <> NEW.id;
  IF v_used + NEW.amount_minor > v_payment.amount_minor THEN
    RAISE EXCEPTION 'That is more than the payment of %', v_payment.amount_minor
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(sum(amount_minor), 0) INTO v_used FROM payment_allocations
   WHERE invoice_id = NEW.invoice_id AND released_at IS NULL AND id <> NEW.id;
  IF v_used + NEW.amount_minor > v_invoice.total_minor THEN
    RAISE EXCEPTION 'That is more than invoice % still owes', v_invoice.invoice_number
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.instalment_id IS NOT NULL THEN
    SELECT * INTO v_instalment FROM invoice_instalments WHERE id = NEW.instalment_id FOR UPDATE;
    IF v_instalment.invoice_id <> NEW.invoice_id THEN
      RAISE EXCEPTION 'That instalment belongs to a different invoice' USING ERRCODE = 'check_violation';
    END IF;
    SELECT coalesce(sum(amount_minor), 0) INTO v_used FROM payment_allocations
     WHERE instalment_id = NEW.instalment_id AND released_at IS NULL AND id <> NEW.id;
    IF v_used + NEW.amount_minor > v_instalment.amount_minor THEN
      RAISE EXCEPTION 'That is more than the instalment' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_allocations_fit
  BEFORE INSERT OR UPDATE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION assert_allocation_fits();

-- "Paid" is never typed in: the invoice and instalment amounts paid, and the
-- status that follows, are recomputed from live allocations on every change.
CREATE OR REPLACE FUNCTION refresh_paid_amounts()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_paid bigint;
  v_total bigint;
BEGIN
  SELECT coalesce(sum(amount_minor), 0) INTO v_paid FROM payment_allocations
   WHERE invoice_id = NEW.invoice_id AND released_at IS NULL;
  SELECT total_minor INTO v_total FROM invoices WHERE id = NEW.invoice_id;
  UPDATE invoices
     SET amount_paid_minor = v_paid,
         status = CASE
           WHEN status = 'VOID' THEN status
           WHEN v_paid >= v_total THEN 'PAID'::invoice_status
           WHEN v_paid > 0 THEN 'PARTIALLY_PAID'::invoice_status
           ELSE 'ISSUED'::invoice_status END,
         version = version + 1,
         updated_at = now()
   WHERE id = NEW.invoice_id;

  IF NEW.instalment_id IS NOT NULL THEN
    SELECT coalesce(sum(amount_minor), 0) INTO v_paid FROM payment_allocations
     WHERE instalment_id = NEW.instalment_id AND released_at IS NULL;
    UPDATE invoice_instalments
       SET amount_paid_minor = v_paid,
           status = CASE
             WHEN v_paid >= amount_minor THEN 'PAID'::instalment_status
             WHEN v_paid > 0 THEN 'PARTIALLY_PAID'::instalment_status
             ELSE 'PENDING'::instalment_status END,
           updated_at = now()
     WHERE id = NEW.instalment_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER payment_allocations_refresh_paid
  AFTER INSERT OR UPDATE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION refresh_paid_amounts();

CREATE TRIGGER payment_allocations_no_delete
  BEFORE DELETE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- ── Gap-free document numbers ────────────────────────────────────────────────

-- INV-2026-000001, RCT-2026-000001. The counter row is locked for the rest of
-- the transaction, so a payment that rolls back gives its number back.
CREATE OR REPLACE FUNCTION next_document_number(p_key text, p_prefix text)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  v_value   bigint;
  v_padding smallint;
BEGIN
  INSERT INTO number_sequences (key, prefix, next_value, padding, updated_at)
  VALUES (p_key, p_prefix, 1, 6, now())
  ON CONFLICT (key) DO NOTHING;
  SELECT next_value, padding INTO v_value, v_padding FROM number_sequences WHERE key = p_key FOR UPDATE;
  UPDATE number_sequences SET next_value = v_value + 1, updated_at = now() WHERE key = p_key;
  RETURN p_prefix || lpad(v_value::text, v_padding, '0');
END;
$$;

-- ── Seeded categories (schema §19) ───────────────────────────────────────────

INSERT INTO fee_categories (code, name, is_system, sort_order, updated_at) VALUES
  ('TUITION', 'Tuition', true, 10, now()),
  ('ADMISSION', 'Admission', true, 20, now()),
  ('EXAMINATION', 'Examination', true, 30, now()),
  ('PTA', 'PTA dues', true, 40, now()),
  ('BOARDING', 'Boarding and hostel', true, 50, now()),
  ('FEEDING', 'Feeding', true, 60, now()),
  ('UNIFORM', 'Uniform', true, 70, now()),
  ('BOOKS', 'Books', true, 80, now()),
  ('EXCURSION', 'Excursion', true, 90, now()),
  ('ICT', 'ICT levy', true, 100, now()),
  ('APPLICATION', 'Application fee', true, 110, now())
ON CONFLICT (code) DO NOTHING;

-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "fee_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fee_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fee_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_instalments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "number_sequences" ENABLE ROW LEVEL SECURITY;
