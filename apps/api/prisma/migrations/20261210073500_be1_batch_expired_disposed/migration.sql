-- AlterEnum: add EXPIRED and DISPOSED to BatchStatus
ALTER TYPE "BatchStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';
ALTER TYPE "BatchStatus" ADD VALUE IF NOT EXISTS 'DISPOSED';

-- AlterTable: add disposal audit fields to inventory_batches
ALTER TABLE "inventory_batches"
  ADD COLUMN "disposed_at" TIMESTAMP(3),
  ADD COLUMN "disposed_by_id" TEXT,
  ADD COLUMN "disposal_reason" TEXT;

-- AddForeignKey
ALTER TABLE "inventory_batches"
  ADD CONSTRAINT "inventory_batches_disposed_by_id_fkey"
  FOREIGN KEY ("disposed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
