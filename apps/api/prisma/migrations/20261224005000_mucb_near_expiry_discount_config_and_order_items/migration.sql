-- Additive migration for Muc B: Configurable per-branch near-expiry discount rules & OrderItem discount audit fields
-- Default seed state: near_expiry_discount_enabled = false, near_expiry_apply_b2b = false, rules empty.
-- DO NOT auto-run on shared Neon DB without user approval.

ALTER TABLE "branches"
  ADD COLUMN IF NOT EXISTS "near_expiry_discount_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "near_expiry_apply_b2b" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "near_expiry_discount_rules" (
  "id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "hours_before_expiry" INTEGER NOT NULL,
  "discount_percent" INTEGER NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_by_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "near_expiry_discount_rules_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "near_expiry_discount_rules_branch_id_fkey"
    FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "near_expiry_discount_rules_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "near_expiry_discount_rules_branch_id_hours_before_expiry_key"
  ON "near_expiry_discount_rules"("branch_id", "hours_before_expiry");

CREATE INDEX IF NOT EXISTS "near_expiry_discount_rules_branch_id_idx"
  ON "near_expiry_discount_rules"("branch_id");

ALTER TABLE "order_items"
  ADD COLUMN IF NOT EXISTS "original_unit_price" INTEGER,
  ADD COLUMN IF NOT EXISTS "discount_percent" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "near_expiry_discount_amount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "discount_reason" TEXT;

UPDATE "order_items"
  SET "original_unit_price" = "unit_price"
  WHERE "original_unit_price" IS NULL;
