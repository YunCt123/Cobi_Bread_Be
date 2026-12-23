-- Additive migration for payOS auto-confirmation & unmatched reconciliation
-- Database is currently at 23/23 migrations. DO NOT auto-run on shared Neon DB without user approval.

ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'PAYOS';

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "payos_order_code" BIGINT,
  ADD COLUMN IF NOT EXISTS "payos_payment_link_id" TEXT,
  ADD COLUMN IF NOT EXISTS "payos_checkout_url" TEXT,
  ADD COLUMN IF NOT EXISTS "payos_qr_code" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "orders_payos_order_code_key"
  ON "orders"("payos_order_code");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayosUnmatchedStatus') THEN
    CREATE TYPE "PayosUnmatchedStatus" AS ENUM ('UNMATCHED', 'ASSIGNED', 'IGNORED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "payos_unmatched_payments" (
  "id" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "payment_link_id" TEXT,
  "order_code" BIGINT,
  "amount" INTEGER NOT NULL,
  "currency" TEXT DEFAULT 'VND',
  "description" TEXT,
  "account_number" TEXT,
  "transaction_date_time" TEXT,
  "reason" TEXT NOT NULL,
  "status" "PayosUnmatchedStatus" NOT NULL DEFAULT 'UNMATCHED',
  "assigned_order_id" TEXT,
  "resolved_by_id" TEXT,
  "resolved_at" TIMESTAMP(3),
  "raw_payload" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "payos_unmatched_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payos_unmatched_payments_assigned_order_id_fkey"
    FOREIGN KEY ("assigned_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "payos_unmatched_payments_resolved_by_id_fkey"
    FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "payos_unmatched_payments_reference_key"
  ON "payos_unmatched_payments"("reference");

CREATE INDEX IF NOT EXISTS "payos_unmatched_payments_status_created_at_idx"
  ON "payos_unmatched_payments"("status", "created_at");

CREATE INDEX IF NOT EXISTS "payos_unmatched_payments_order_code_idx"
  ON "payos_unmatched_payments"("order_code");
