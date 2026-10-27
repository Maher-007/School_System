-- ─────────────────────────────────────────────────────────────────────────────
-- Fees, stage 3a of schema §19: refunds, credits and write-offs, reversals
--
-- Money handed back, and corrections to what is owed, asked for by one person
-- and approved by another (A31). An approved credit or write-off pays bills
-- the way money does, so allocations now come from a payment or from one.
-- A bounced cheque is reversed: the payment stays, REVERSED, and pays nothing.
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "refund_status" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "adjustment_type" AS ENUM ('DEBIT', 'CREDIT', 'WRITE_OFF');

-- CreateEnum
CREATE TYPE "approval_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "payment_allocations" ADD COLUMN     "adjustment_id" UUID,
ALTER COLUMN "payment_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "reversal_reason" TEXT,
ADD COLUMN     "reversed_at" TIMESTAMPTZ(6),
ADD COLUMN     "reversed_by" UUID;

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "refund_number" TEXT NOT NULL,
    "payment_id" UUID NOT NULL,
    "fee_account_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "method" "payment_method" NOT NULL,
    "status" "refund_status" NOT NULL DEFAULT 'REQUESTED',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "paid_out_reference" TEXT,
    "provider_refund_reference" TEXT,
    "processed_at" TIMESTAMPTZ(6),
    "failure_reason" TEXT,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_adjustments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "adjustment_number" TEXT NOT NULL,
    "fee_account_id" UUID NOT NULL,
    "invoice_id" UUID,
    "adjustment_type" "adjustment_type" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "approval_status" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,

    CONSTRAINT "account_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "refunds_refund_number_key" ON "refunds"("refund_number");

-- CreateIndex
CREATE INDEX "refunds_status_created_at_idx" ON "refunds"("status", "created_at");

-- CreateIndex
CREATE INDEX "refunds_payment_id_idx" ON "refunds"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "account_adjustments_adjustment_number_key" ON "account_adjustments"("adjustment_number");

-- CreateIndex
CREATE INDEX "account_adjustments_status_created_at_idx" ON "account_adjustments"("status", "created_at");

-- CreateIndex
CREATE INDEX "account_adjustments_fee_account_id_idx" ON "account_adjustments"("fee_account_id");

-- CreateIndex
CREATE INDEX "payment_allocations_adjustment_id_idx" ON "payment_allocations"("adjustment_id");

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_adjustment_id_fkey" FOREIGN KEY ("adjustment_id") REFERENCES "account_adjustments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_by_fkey" FOREIGN KEY ("reversed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_adjustment_id_fkey" FOREIGN KEY ("adjustment_id") REFERENCES "account_adjustments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_adjustments" ADD CONSTRAINT "account_adjustments_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_adjustments" ADD CONSTRAINT "account_adjustments_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_adjustments" ADD CONSTRAINT "account_adjustments_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_adjustments" ADD CONSTRAINT "account_adjustments_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "account_adjustments" ADD CONSTRAINT "account_adjustments_rejected_by_fkey" FOREIGN KEY ("rejected_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "account_adjustments" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules the tables above must keep (schema §19, A31)
-- ═════════════════════════════════════════════════════════════════════════════

-- ── The ledger names what each entry is for ──────────────────────────────────

-- A refund, an adjustment and a reversal each reach the ledger exactly once,
-- and an entry of those kinds always says which one it is.
CREATE UNIQUE INDEX ledger_entries_one_per_refund
  ON "ledger_entries" (refund_id) WHERE refund_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_entries_one_per_adjustment
  ON "ledger_entries" (adjustment_id) WHERE adjustment_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_entries_one_reversal_per_payment
  ON "ledger_entries" (payment_id) WHERE entry_type = 'PAYMENT_REVERSAL';
ALTER TABLE "ledger_entries" ADD CONSTRAINT ledger_entries_refund_named
  CHECK ((entry_type = 'REFUND') = (refund_id IS NOT NULL));
ALTER TABLE "ledger_entries" ADD CONSTRAINT ledger_entries_adjustment_named
  CHECK ((entry_type IN ('ADJUSTMENT_DEBIT', 'ADJUSTMENT_CREDIT', 'WRITE_OFF')) = (adjustment_id IS NOT NULL));
ALTER TABLE "ledger_entries" ADD CONSTRAINT ledger_entries_payment_named
  CHECK (entry_type NOT IN ('PAYMENT', 'PAYMENT_REVERSAL', 'REFUND') OR payment_id IS NOT NULL);

-- ── Payments: a reversal is final ────────────────────────────────────────────

ALTER TABLE "payments" ADD CONSTRAINT payments_reversal_is_complete CHECK (
  (status = 'REVERSED') = (reversed_by IS NOT NULL AND reversed_at IS NOT NULL AND reversal_reason IS NOT NULL)
);

-- As before (what was received never changes, nothing is deleted), and now:
-- a reversed payment stays reversed, and who reversed it, when and why, stay put.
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
  IF OLD.status = 'REVERSED' AND (
       NEW.status <> 'REVERSED'
       OR (NEW.reversed_by, NEW.reversed_at, NEW.reversal_reason)
          IS DISTINCT FROM (OLD.reversed_by, OLD.reversed_at, OLD.reversal_reason)
     ) THEN
    RAISE EXCEPTION 'A reversed payment stays reversed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- ── Allocations: from a payment, or from an approved credit ──────────────────

ALTER TABLE "payment_allocations" ADD CONSTRAINT payment_allocations_one_source
  CHECK (num_nonnulls(payment_id, adjustment_id) = 1);

-- Never more than its source can give, nor than the invoice or instalment
-- still owes; checked under locks on all three. A payment gives its amount
-- less what has been refunded from it, and nothing once reversed. An
-- adjustment gives only once approved, and only a credit or a write-off.
CREATE OR REPLACE FUNCTION assert_allocation_fits()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_payment    payments;
  v_adjustment account_adjustments;
  v_invoice    invoices;
  v_instalment invoice_instalments;
  v_account    uuid;
  v_available  bigint;
  v_used       bigint;
BEGIN
  IF NEW.released_at IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'A released allocation stays released' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.payment_id, NEW.adjustment_id, NEW.invoice_id, NEW.instalment_id, NEW.amount_minor)
                          IS DISTINCT FROM (OLD.payment_id, OLD.adjustment_id, OLD.invoice_id, OLD.instalment_id, OLD.amount_minor) THEN
    RAISE EXCEPTION 'An allocation is released, never edited' USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.payment_id IS NOT NULL THEN
    SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id FOR UPDATE;
    IF v_payment.status = 'REVERSED' THEN
      RAISE EXCEPTION 'A reversed payment pays for nothing' USING ERRCODE = 'check_violation';
    END IF;
    v_account := v_payment.fee_account_id;
    SELECT v_payment.amount_minor - coalesce(sum(amount_minor), 0) INTO v_available FROM refunds
     WHERE payment_id = v_payment.id AND status IN ('APPROVED', 'PROCESSING', 'COMPLETED');
    SELECT coalesce(sum(amount_minor), 0) INTO v_used FROM payment_allocations
     WHERE payment_id = NEW.payment_id AND released_at IS NULL AND id <> NEW.id;
  ELSE
    SELECT * INTO v_adjustment FROM account_adjustments WHERE id = NEW.adjustment_id FOR UPDATE;
    IF v_adjustment.status <> 'APPROVED' OR v_adjustment.adjustment_type NOT IN ('CREDIT', 'WRITE_OFF') THEN
      RAISE EXCEPTION 'Only an approved credit or write-off pays for a bill' USING ERRCODE = 'check_violation';
    END IF;
    v_account := v_adjustment.fee_account_id;
    v_available := v_adjustment.amount_minor;
    SELECT coalesce(sum(amount_minor), 0) INTO v_used FROM payment_allocations
     WHERE adjustment_id = NEW.adjustment_id AND released_at IS NULL AND id <> NEW.id;
  END IF;
  IF v_used + NEW.amount_minor > v_available THEN
    RAISE EXCEPTION 'That is more than the % left to give', v_available - v_used
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_invoice FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF v_invoice.status IN ('DRAFT', 'VOID') THEN
    RAISE EXCEPTION 'Only an issued invoice can be paid' USING ERRCODE = 'check_violation';
  END IF;
  IF v_invoice.fee_account_id <> v_account THEN
    RAISE EXCEPTION 'That belongs to a different pupil''s account' USING ERRCODE = 'check_violation';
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

-- ── Refunds: two people, never more than was paid ────────────────────────────

ALTER TABLE "refunds" ADD CONSTRAINT refunds_amount_positive CHECK (amount_minor > 0);
ALTER TABLE "refunds" ADD CONSTRAINT refunds_currency_code CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE "refunds" ADD CONSTRAINT refunds_has_reason CHECK (length(btrim(reason)) >= 3);
ALTER TABLE "refunds" ADD CONSTRAINT refunds_two_people
  CHECK (approved_by IS NULL OR approved_by <> requested_by);
ALTER TABLE "refunds" ADD CONSTRAINT refunds_approved_is_complete
  CHECK (status NOT IN ('APPROVED', 'PROCESSING', 'COMPLETED') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE "refunds" ADD CONSTRAINT refunds_rejected_is_complete
  CHECK (status <> 'REJECTED' OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND rejection_reason IS NOT NULL));
ALTER TABLE "refunds" ADD CONSTRAINT refunds_completed_is_dated
  CHECK (status <> 'COMPLETED' OR processed_at IS NOT NULL);

-- What was asked for never changes; the status only moves forward; nothing is
-- deleted. Live refunds never add up to more than the payment, checked under
-- a lock on it so two cannot race past.
--
--   REQUESTED  -> APPROVED | REJECTED | COMPLETED (an offline refund, paid out on approval)
--   APPROVED   -> PROCESSING | COMPLETED | FAILED
--   PROCESSING -> COMPLETED | FAILED
CREATE OR REPLACE FUNCTION refund_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_payment payments;
  v_refunded bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A refund is part of the record and cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.refund_number, NEW.payment_id, NEW.fee_account_id, NEW.amount_minor, NEW.currency, NEW.reason,
        NEW.method, NEW.requested_by)
       IS DISTINCT FROM
       (OLD.refund_number, OLD.payment_id, OLD.fee_account_id, OLD.amount_minor, OLD.currency, OLD.reason,
        OLD.method, OLD.requested_by) THEN
      RAISE EXCEPTION 'What a refund was asked for cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
         (OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED', 'COMPLETED'))
      OR (OLD.status = 'APPROVED' AND NEW.status IN ('PROCESSING', 'COMPLETED', 'FAILED'))
      OR (OLD.status = 'PROCESSING' AND NEW.status IN ('COMPLETED', 'FAILED'))
    ) THEN
      RAISE EXCEPTION 'A refund cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO v_payment FROM payments WHERE id = NEW.payment_id FOR UPDATE;
  IF v_payment.fee_account_id <> NEW.fee_account_id OR v_payment.currency <> NEW.currency THEN
    RAISE EXCEPTION 'A refund comes from its own pupil''s payment, in its currency' USING ERRCODE = 'check_violation';
  END IF;
  IF v_payment.status NOT IN ('CONFIRMED', 'PARTIALLY_REFUNDED') THEN
    RAISE EXCEPTION 'Payment % cannot be refunded: it is %', v_payment.receipt_number, v_payment.status
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount_minor), 0) INTO v_refunded FROM refunds
   WHERE payment_id = NEW.payment_id AND status NOT IN ('REJECTED', 'FAILED');
  IF v_refunded + NEW.amount_minor > v_payment.amount_minor THEN
    RAISE EXCEPTION 'That is more than the % of payment % not already refunded',
      v_payment.amount_minor - v_refunded, v_payment.receipt_number
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER refunds_rules
  BEFORE INSERT OR UPDATE OR DELETE ON "refunds"
  FOR EACH ROW EXECUTE FUNCTION refund_rules();

-- ── Adjustments: two people, credits only ────────────────────────────────────

ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_amount_positive CHECK (amount_minor > 0);
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_currency_code CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_has_reason CHECK (length(btrim(reason)) >= 3);
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_two_people
  CHECK (approved_by IS NULL OR approved_by <> requested_by);
-- A charge goes on a bill, where it has a due date and is chased like any
-- other. Adjustments only ever take off.
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_credits_only
  CHECK (adjustment_type IN ('CREDIT', 'WRITE_OFF'));
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_approved_is_complete
  CHECK (status <> 'APPROVED' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE "account_adjustments" ADD CONSTRAINT account_adjustments_rejected_is_complete
  CHECK (status <> 'REJECTED' OR (rejected_by IS NOT NULL AND rejected_at IS NOT NULL AND rejection_reason IS NOT NULL));

--   PENDING -> APPROVED | REJECTED, and nothing after that.
CREATE OR REPLACE FUNCTION account_adjustment_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_invoice invoices;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An adjustment is part of the record and cannot be deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_id IS NOT NULL THEN
      SELECT * INTO v_invoice FROM invoices WHERE id = NEW.invoice_id;
      IF v_invoice.fee_account_id <> NEW.fee_account_id THEN
        RAISE EXCEPTION 'That bill belongs to a different pupil''s account' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.adjustment_number, NEW.fee_account_id, NEW.invoice_id, NEW.adjustment_type, NEW.amount_minor,
      NEW.currency, NEW.reason, NEW.requested_by)
     IS DISTINCT FROM
     (OLD.adjustment_number, OLD.fee_account_id, OLD.invoice_id, OLD.adjustment_type, OLD.amount_minor,
      OLD.currency, OLD.reason, OLD.requested_by) THEN
    RAISE EXCEPTION 'What an adjustment was asked for cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REJECTED')) THEN
    RAISE EXCEPTION 'An adjustment cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER account_adjustments_rules
  BEFORE INSERT OR UPDATE OR DELETE ON "account_adjustments"
  FOR EACH ROW EXECUTE FUNCTION account_adjustment_rules();
