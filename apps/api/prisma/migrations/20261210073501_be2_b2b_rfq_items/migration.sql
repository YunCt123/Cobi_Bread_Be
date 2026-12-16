-- CreateTable: b2b_rfq_items
CREATE TABLE "b2b_rfq_items" (
    "id" TEXT NOT NULL,
    "rfq_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "b2b_rfq_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "b2b_rfq_items_rfq_id_product_id_key" ON "b2b_rfq_items"("rfq_id", "product_id");
CREATE INDEX "b2b_rfq_items_rfq_id_idx" ON "b2b_rfq_items"("rfq_id");
CREATE INDEX "b2b_rfq_items_product_id_idx" ON "b2b_rfq_items"("product_id");

-- AddForeignKey
ALTER TABLE "b2b_rfq_items"
  ADD CONSTRAINT "b2b_rfq_items_rfq_id_fkey"
  FOREIGN KEY ("rfq_id") REFERENCES "b2b_rfqs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "b2b_rfq_items"
  ADD CONSTRAINT "b2b_rfq_items_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
