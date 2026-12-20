-- Mục 4: Cấu hình thanh toán QR ngân hàng (VietQR) theo chi nhánh & theo dõi hạn thanh toán / người xác nhận đơn
-- Migration thuần additive (KHÔNG xóa/sửa cột cũ, an toàn cho Neon DB dùng chung)

-- 1. Bổ sung phương thức thanh toán VIETQR vào enum PaymentMethod
ALTER TYPE "PaymentMethod" ADD VALUE IF NOT EXISTS 'VIETQR';

-- 2. Tạo bảng cấu hình thanh toán QR ngân hàng theo từng chi nhánh (1-1 với branches)
CREATE TABLE IF NOT EXISTS "branch_payment_configs" (
    "id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "bank_code" TEXT NOT NULL,
    "bank_bin" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "payment_note" TEXT,
    "updated_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branch_payment_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "branch_payment_configs_branch_id_key"
    ON "branch_payment_configs"("branch_id");

CREATE INDEX IF NOT EXISTS "branch_payment_configs_is_enabled_idx"
    ON "branch_payment_configs"("is_enabled");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'branch_payment_configs_branch_id_fkey'
    ) THEN
        ALTER TABLE "branch_payment_configs"
            ADD CONSTRAINT "branch_payment_configs_branch_id_fkey"
            FOREIGN KEY ("branch_id") REFERENCES "branches"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'branch_payment_configs_updated_by_id_fkey'
    ) THEN
        ALTER TABLE "branch_payment_configs"
            ADD CONSTRAINT "branch_payment_configs_updated_by_id_fkey"
            FOREIGN KEY ("updated_by_id") REFERENCES "users"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

-- 3. Bổ sung cột thời điểm hết hạn chờ chuyển khoản & người xác nhận thanh toán trên orders (nullable, mở sẵn cho Phương án 2 webhook)
ALTER TABLE "orders"
    ADD COLUMN IF NOT EXISTS "payment_expires_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "confirmed_by_id" TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'orders_confirmed_by_id_fkey'
    ) THEN
        ALTER TABLE "orders"
            ADD CONSTRAINT "orders_confirmed_by_id_fkey"
            FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS "orders_payment_status_status_payment_expires_at_idx"
    ON "orders"("payment_status", "status", "payment_expires_at");
