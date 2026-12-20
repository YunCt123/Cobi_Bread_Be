-- CreateEnum
CREATE TYPE "OrderSource" AS ENUM ('RETAIL', 'POS', 'B2B');

-- AlterTable (Additive)
ALTER TABLE "products" ADD COLUMN "wholesale_price" INTEGER;
ALTER TABLE "orders" ADD COLUMN "source" "OrderSource" NOT NULL DEFAULT 'RETAIL';

-- Backfill dữ liệu cũ an toàn:
-- 1. Đơn có staff_id -> POS
UPDATE "orders"
SET "source" = 'POS'
WHERE "staff_id" IS NOT NULL;

-- 2. Đơn không có staff_id và đặt bởi tài khoản role = 'B2B' -> B2B (còn lại giữ mặc định 'RETAIL')
UPDATE "orders" o
SET "source" = 'B2B'
FROM "users" u
WHERE o."user_id" = u."id"
  AND o."staff_id" IS NULL
  AND u."role" = 'B2B';

-- CreateIndex
CREATE INDEX "orders_source_created_at_idx" ON "orders"("source", "created_at");
CREATE INDEX "orders_branch_id_source_created_at_idx" ON "orders"("branch_id", "source", "created_at");
