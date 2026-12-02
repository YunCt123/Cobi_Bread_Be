-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('IN_TRANSIT', 'AVAILABLE');

-- AlterEnum: PaymentMethod -> only COD and BANK_TRANSFER
CREATE TYPE "PaymentMethod_new" AS ENUM ('COD', 'BANK_TRANSFER');
ALTER TABLE "orders"
  ALTER COLUMN "payment_method" TYPE "PaymentMethod_new"
  USING (
    CASE
      WHEN "payment_method"::text IN ('VNPAY', 'MOMO') THEN 'BANK_TRANSFER'
      ELSE "payment_method"::text
    END::"PaymentMethod_new"
  );
ALTER TYPE "PaymentMethod" RENAME TO "PaymentMethod_old";
ALTER TYPE "PaymentMethod_new" RENAME TO "PaymentMethod";
DROP TYPE "PaymentMethod_old";

-- AlterTable: Branch
ALTER TABLE "branches"
  ADD COLUMN "region" TEXT NOT NULL DEFAULT 'Hồ Chí Minh',
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION;

CREATE INDEX "branches_region_idx" ON "branches"("region");

-- Backfill region & coordinates for existing 5 Cobi Bread branches
UPDATE "branches" SET "region" = 'Hồ Chí Minh', "latitude" = 10.7294, "longitude" = 106.7217 WHERE "name" = 'Cobi Bread Tower';
UPDATE "branches" SET "region" = 'Long An', "latitude" = 10.6305, "longitude" = 106.7153 WHERE "name" = 'Cobi Bread Home';
UPDATE "branches" SET "region" = 'Hà Nội', "latitude" = 20.9896, "longitude" = 105.7517 WHERE "name" = 'AEON Mall Hà Đông';
UPDATE "branches" SET "region" = 'Hà Nội', "latitude" = 21.0074, "longitude" = 105.7929 WHERE "name" = 'Go! Thăng Long';
UPDATE "branches" SET "region" = 'Hà Nội', "latitude" = 21.0144, "longitude" = 105.7782 WHERE "name" = 'TTTM The Garden';

-- AlterTable: InventoryBatch
ALTER TABLE "inventory_batches"
  ADD COLUMN "status" "BatchStatus" NOT NULL DEFAULT 'AVAILABLE',
  ADD COLUMN "received_at" TIMESTAMP(3),
  ADD COLUMN "received_by_id" TEXT;

CREATE INDEX "inventory_batches_branch_id_product_id_status_expires_at_idx"
  ON "inventory_batches"("branch_id", "product_id", "status", "expires_at");

ALTER TABLE "inventory_batches"
  ADD CONSTRAINT "inventory_batches_received_by_id_fkey"
  FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable: Order
ALTER TABLE "orders"
  ADD COLUMN "customer_email" TEXT,
  ADD COLUMN "discount_amount" INTEGER NOT NULL DEFAULT 0;
