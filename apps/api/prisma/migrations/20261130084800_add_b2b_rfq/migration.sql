-- CreateEnum
CREATE TYPE "BusinessType" AS ENUM ('CAFE', 'HOTEL', 'RESTAURANT', 'DISTRIBUTOR', 'OTHER');

-- CreateEnum
CREATE TYPE "RfqStatus" AS ENUM ('NEW', 'CONTACTED', 'QUOTED', 'WON', 'LOST');

-- CreateTable
CREATE TABLE "b2b_rfqs" (
    "id" TEXT NOT NULL,
    "company_name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "business_type" "BusinessType" NOT NULL,
    "expected_volume" TEXT NOT NULL,
    "product_interests" JSONB,
    "notes" TEXT,
    "status" "RfqStatus" NOT NULL DEFAULT 'NEW',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "b2b_rfqs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "b2b_rfqs_status_created_at_idx" ON "b2b_rfqs"("status", "created_at");
