-- AlterTable
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN "temp_password_expires_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "b2b_rfqs" ADD COLUMN "provisioned_at" TIMESTAMP(3);
