-- AlterTable: add paid_at and payment_reference to orders
ALTER TABLE "orders"
  ADD COLUMN "paid_at" TIMESTAMP(3),
  ADD COLUMN "payment_reference" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "orders_payment_reference_key" ON "orders"("payment_reference");
