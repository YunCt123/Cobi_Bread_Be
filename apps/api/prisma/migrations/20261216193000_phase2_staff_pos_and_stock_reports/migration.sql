-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'CASH';

-- CreateEnum
CREATE TYPE "StockReportStatus" AS ENUM ('NEW', 'READ');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "staff_id" TEXT;

-- CreateTable
CREATE TABLE "stock_reports" (
    "id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "staff_id" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "note" TEXT,
    "status" "StockReportStatus" NOT NULL DEFAULT 'NEW',
    "read_at" TIMESTAMP(3),
    "read_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "orders_branch_id_staff_id_created_at_idx" ON "orders"("branch_id", "staff_id", "created_at");

-- CreateIndex
CREATE INDEX "stock_reports_branch_id_status_created_at_idx" ON "stock_reports"("branch_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "stock_reports_staff_id_created_at_idx" ON "stock_reports"("staff_id", "created_at");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reports" ADD CONSTRAINT "stock_reports_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reports" ADD CONSTRAINT "stock_reports_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reports" ADD CONSTRAINT "stock_reports_read_by_id_fkey" FOREIGN KEY ("read_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
