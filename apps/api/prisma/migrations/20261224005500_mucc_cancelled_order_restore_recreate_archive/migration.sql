-- Additive migration for Muc C: Cancelled order lifecycle (previous_status, archived_at, recreated_from_order_id)
-- DO NOT auto-run on shared Neon DB without user approval.

ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "previous_status" "OrderStatus",
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "recreated_from_order_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_recreated_from_order_id_fkey'
  ) THEN
    ALTER TABLE "orders"
      ADD CONSTRAINT "orders_recreated_from_order_id_fkey"
      FOREIGN KEY ("recreated_from_order_id") REFERENCES "orders"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "orders_branch_id_archived_at_created_at_idx"
  ON "orders"("branch_id", "archived_at", "created_at");
