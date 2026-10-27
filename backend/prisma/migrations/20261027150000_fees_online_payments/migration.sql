-- ─────────────────────────────────────────────────────────────────────────────
-- Fees, stage 3b of schema §19: online payments through the gateway (D3)
--
-- A transaction is opened here and paid on the gateway's hosted page. Only our
-- own verify call settles it, prompted by a signed webhook, a poll or the
-- sweep; the browser's return credits nothing (API §4.6). Guardians pay
-- online only when the school has flagged them (E4).
-- ─────────────────────────────────────────────────────────────────────────────

-- CreateEnum
CREATE TYPE "payment_purpose" AS ENUM ('FEES', 'ADMISSION_APPLICATION_FEE');

-- CreateEnum
CREATE TYPE "requested_channel" AS ENUM ('CARD', 'MOBILE_MONEY', 'ANY');

-- CreateEnum
CREATE TYPE "txn_status" AS ENUM ('INITIATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'ABANDONED', 'CANCELLED', 'AMOUNT_MISMATCH', 'REVERSED', 'REFUNDED', 'PARTIALLY_REFUNDED');

-- CreateEnum
CREATE TYPE "txn_event_source" AS ENUM ('INITIATION', 'WEBHOOK', 'VERIFY_API', 'BROWSER_RETURN', 'RECONCILIATION_JOB', 'ADMIN');

-- CreateEnum
CREATE TYPE "webhook_processing_status" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED_DUPLICATE', 'REJECTED_BAD_SIGNATURE', 'FAILED');

-- AlterTable
ALTER TABLE "student_guardians" ALTER COLUMN "can_make_payments" SET DEFAULT false;

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "reference" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "initiated_by_user_id" UUID NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'PAYSTACK',
    "purpose" "payment_purpose" NOT NULL DEFAULT 'FEES',
    "fee_account_id" UUID,
    "student_id" UUID,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "channel_requested" "requested_channel" NOT NULL DEFAULT 'ANY',
    "status" "txn_status" NOT NULL DEFAULT 'INITIATED',
    "provider_transaction_id" TEXT,
    "authorization_url" TEXT,
    "access_code" TEXT,
    "channel_used" TEXT,
    "card_brand" TEXT,
    "card_last4" CHAR(4),
    "momo_provider" TEXT,
    "momo_number_masked" TEXT,
    "gateway_fee_minor" BIGINT,
    "gateway_message" TEXT,
    "failure_reason" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "succeeded_at" TIMESTAMPTZ(6),
    "client_ip" INET,
    "user_agent" TEXT,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transaction_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payment_transaction_id" UUID NOT NULL,
    "from_status" "txn_status",
    "to_status" "txn_status" NOT NULL,
    "source" "txn_event_source" NOT NULL,
    "webhook_event_id" UUID,
    "actor_user_id" UUID,
    "detail" JSONB,

    CONSTRAINT "payment_transaction_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "provider" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "event_type" TEXT,
    "signature_valid" BOOLEAN NOT NULL,
    "source_ip" INET,
    "headers" JSONB,
    "payload" JSONB,
    "processing_status" "webhook_processing_status" NOT NULL DEFAULT 'RECEIVED',
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "processed_at" TIMESTAMPTZ(6),
    "processing_error" TEXT,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_reference_key" ON "payment_transactions"("reference");

-- CreateIndex
CREATE INDEX "payment_transactions_fee_account_id_created_at_idx" ON "payment_transactions"("fee_account_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "payment_transactions_initiated_by_user_id_created_at_idx" ON "payment_transactions"("initiated_by_user_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_initiated_by_user_id_idempotency_key_key" ON "payment_transactions"("initiated_by_user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "payment_transaction_events_payment_transaction_id_created_a_idx" ON "payment_transaction_events"("payment_transaction_id", "created_at");

-- CreateIndex
CREATE INDEX "webhook_events_processing_status_created_at_idx" ON "webhook_events"("processing_status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_provider_dedupe_key_key" ON "webhook_events"("provider", "dedupe_key");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_initiated_by_user_id_fkey" FOREIGN KEY ("initiated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_fee_account_id_fkey" FOREIGN KEY ("fee_account_id") REFERENCES "fee_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transaction_events" ADD CONSTRAINT "payment_transaction_events_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transaction_events" ADD CONSTRAINT "payment_transaction_events_webhook_event_id_fkey" FOREIGN KEY ("webhook_event_id") REFERENCES "webhook_events"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transaction_events" ADD CONSTRAINT "payment_transaction_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ── Row Level Security, like every other table (20261024090000) ──────────────

ALTER TABLE "payment_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_transaction_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "webhook_events" ENABLE ROW LEVEL SECURITY;

-- ═════════════════════════════════════════════════════════════════════════════
-- The rules the tables above must keep (schema §19, §3.2; API §4.6)
--
-- Four independent unique constraints stand between a duplicate webhook and
-- a double credit: one webhook row per delivery (webhook_events), one
-- transaction per reference, one payment per transaction (payments), and one
-- PAYMENT ledger entry per payment (stage 1). Each would stop it alone.
-- ═════════════════════════════════════════════════════════════════════════════

-- ── Transactions ─────────────────────────────────────────────────────────────

ALTER TABLE "payment_transactions" ADD CONSTRAINT payment_transactions_amount_positive CHECK (amount_minor > 0);
ALTER TABLE "payment_transactions" ADD CONSTRAINT payment_transactions_currency_code CHECK (currency ~ '^[A-Z]{3}$');
-- The last four digits are the only card data stored, and only digits.
ALTER TABLE "payment_transactions" ADD CONSTRAINT payment_transactions_last4_digits
  CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$');
ALTER TABLE "payment_transactions" ADD CONSTRAINT payment_transactions_fees_name_the_pupil
  CHECK (purpose <> 'FEES' OR (fee_account_id IS NOT NULL AND student_id IS NOT NULL));
ALTER TABLE "payment_transactions" ADD CONSTRAINT payment_transactions_success_is_verified
  CHECK (status NOT IN ('SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED') OR (verified_at IS NOT NULL AND succeeded_at IS NOT NULL));
CREATE UNIQUE INDEX payment_transactions_provider_id_once
  ON "payment_transactions" (provider, provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
-- The sweep reads this: transactions that may still settle.
CREATE INDEX payment_transactions_open_by_expiry
  ON "payment_transactions" (status, expires_at) WHERE status IN ('INITIATED', 'PENDING');

-- What a transaction is for never changes, its gateway id once known stays,
-- and its status only moves as the gateway says:
--
--   INITIATED        -> PENDING | SUCCEEDED | FAILED | ABANDONED | CANCELLED | AMOUNT_MISMATCH
--   PENDING          -> SUCCEEDED | FAILED | ABANDONED | AMOUNT_MISMATCH
--   FAILED|ABANDONED -> SUCCEEDED | AMOUNT_MISMATCH   (the gateway says the money came after all)
--   SUCCEEDED        -> PARTIALLY_REFUNDED | REFUNDED | REVERSED
--   PARTIALLY_REFUNDED -> REFUNDED
CREATE OR REPLACE FUNCTION payment_transaction_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A payment transaction is part of the record and cannot be deleted'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.reference, NEW.idempotency_key, NEW.initiated_by_user_id, NEW.provider, NEW.purpose,
      NEW.fee_account_id, NEW.student_id, NEW.amount_minor, NEW.currency, NEW.channel_requested)
     IS DISTINCT FROM
     (OLD.reference, OLD.idempotency_key, OLD.initiated_by_user_id, OLD.provider, OLD.purpose,
      OLD.fee_account_id, OLD.student_id, OLD.amount_minor, OLD.currency, OLD.channel_requested) THEN
    RAISE EXCEPTION 'What a payment transaction is for cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.provider_transaction_id IS NOT NULL AND NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id THEN
    RAISE EXCEPTION 'A transaction''s gateway id, once known, stays' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'INITIATED' AND NEW.status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'ABANDONED', 'CANCELLED', 'AMOUNT_MISMATCH'))
    OR (OLD.status = 'PENDING' AND NEW.status IN ('SUCCEEDED', 'FAILED', 'ABANDONED', 'AMOUNT_MISMATCH'))
    OR (OLD.status IN ('FAILED', 'ABANDONED') AND NEW.status IN ('SUCCEEDED', 'AMOUNT_MISMATCH'))
    OR (OLD.status = 'SUCCEEDED' AND NEW.status IN ('PARTIALLY_REFUNDED', 'REFUNDED', 'REVERSED'))
    OR (OLD.status = 'PARTIALLY_REFUNDED' AND NEW.status = 'REFUNDED')
  ) THEN
    RAISE EXCEPTION 'A payment transaction cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_transactions_rules
  BEFORE UPDATE OR DELETE ON "payment_transactions"
  FOR EACH ROW EXECUTE FUNCTION payment_transaction_rules();

-- ── An online payment comes from its succeeded transaction, exactly ──────────

-- Recorded only once the transaction has succeeded (that is, verified with
-- the gateway), for the transaction's own pupil, amount and currency.
CREATE OR REPLACE FUNCTION payment_matches_its_transaction()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_txn payment_transactions;
BEGIN
  IF NEW.payment_transaction_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_txn FROM payment_transactions WHERE id = NEW.payment_transaction_id FOR UPDATE;
  IF v_txn.status <> 'SUCCEEDED' THEN
    RAISE EXCEPTION 'An online payment is recorded only once its transaction has succeeded'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (v_txn.fee_account_id, v_txn.amount_minor, v_txn.currency)
     IS DISTINCT FROM (NEW.fee_account_id, NEW.amount_minor, NEW.currency) THEN
    RAISE EXCEPTION 'An online payment is for its transaction''s pupil, amount and currency'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payments_match_their_transaction
  BEFORE INSERT ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payment_matches_its_transaction();

-- ── Events: append-only ──────────────────────────────────────────────────────

CREATE TRIGGER payment_transaction_events_append_only
  BEFORE UPDATE OR DELETE ON "payment_transaction_events"
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- ── Webhooks: kept as they arrived ───────────────────────────────────────────

-- What arrived, and whether its signature held, never change; only how far
-- processing got. Nothing is deleted: a bad signature is evidence.
CREATE OR REPLACE FUNCTION webhook_event_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A received webhook is kept' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.provider, NEW.dedupe_key, NEW.event_type, NEW.signature_valid, NEW.source_ip, NEW.headers, NEW.payload)
     IS DISTINCT FROM
     (OLD.provider, OLD.dedupe_key, OLD.event_type, OLD.signature_valid, OLD.source_ip, OLD.headers, OLD.payload) THEN
    RAISE EXCEPTION 'What a webhook delivered cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT OLD.signature_valid AND NEW.processing_status <> 'REJECTED_BAD_SIGNATURE' THEN
    RAISE EXCEPTION 'A webhook with a bad signature is never processed' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER webhook_events_rules
  BEFORE UPDATE OR DELETE ON "webhook_events"
  FOR EACH ROW EXECUTE FUNCTION webhook_event_rules();

ALTER TABLE "webhook_events" ADD CONSTRAINT webhook_events_bad_signature_rejected
  CHECK (signature_valid OR processing_status = 'REJECTED_BAD_SIGNATURE');
