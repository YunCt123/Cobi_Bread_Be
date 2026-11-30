-- CreateEnum
CREATE TYPE "B2bRfqStatus" AS ENUM ('NEW', 'CONTACTED', 'QUOTED', 'WON', 'LOST', 'CANCELLED');

-- AlterTable: migrate status enum RfqStatus -> B2bRfqStatus
ALTER TABLE "b2b_rfqs" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "b2b_rfqs" ALTER COLUMN "status" TYPE "B2bRfqStatus" USING ("status"::text::"B2bRfqStatus");
ALTER TABLE "b2b_rfqs" ALTER COLUMN "status" SET DEFAULT 'NEW';

-- DropEnum
DROP TYPE "RfqStatus";

-- AlterTable: add rfq_code, user_id, admin_note
ALTER TABLE "b2b_rfqs" ADD COLUMN "rfq_code" TEXT;
ALTER TABLE "b2b_rfqs" ADD COLUMN "user_id" TEXT;
ALTER TABLE "b2b_rfqs" ADD COLUMN "admin_note" TEXT;

-- Backfill unique rfq_code for existing rows
WITH numbered AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS rn,
    TO_CHAR("created_at" AT TIME ZONE 'UTC', 'YYYYMMDD') AS dt
  FROM "b2b_rfqs"
  WHERE "rfq_code" IS NULL
)
UPDATE "b2b_rfqs" t
SET "rfq_code" = 'RFQ-' || n.dt || '-' || LPAD((1000 + n.rn)::TEXT, 4, '0')
FROM numbered n
WHERE t."id" = n."id";

ALTER TABLE "b2b_rfqs" ALTER COLUMN "rfq_code" SET NOT NULL;

-- Migrate product_interests Json? -> String[] @default([]) without subquery inside ALTER COLUMN
ALTER TABLE "b2b_rfqs" ADD COLUMN "product_interests_arr" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "b2b_rfqs" t
SET "product_interests_arr" = COALESCE(
  (
    SELECT ARRAY_AGG(elem ORDER BY ord)
    FROM jsonb_array_elements_text(
      CASE
        WHEN jsonb_typeof(t."product_interests") = 'array' THEN t."product_interests"
        ELSE '[]'::jsonb
      END
    ) WITH ORDINALITY AS x(elem, ord)
  ),
  ARRAY[]::TEXT[]
);

ALTER TABLE "b2b_rfqs" DROP COLUMN "product_interests";
ALTER TABLE "b2b_rfqs" RENAME COLUMN "product_interests_arr" TO "product_interests";

-- CreateIndex
CREATE UNIQUE INDEX "b2b_rfqs_rfq_code_key" ON "b2b_rfqs"("rfq_code");
CREATE INDEX "b2b_rfqs_user_id_idx" ON "b2b_rfqs"("user_id");
CREATE INDEX "b2b_rfqs_email_idx" ON "b2b_rfqs"("email");

-- AddForeignKey
ALTER TABLE "b2b_rfqs" ADD CONSTRAINT "b2b_rfqs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
