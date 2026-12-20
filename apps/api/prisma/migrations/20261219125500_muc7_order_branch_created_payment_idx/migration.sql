-- CreateIndex (Additive — phục vụ truy vấn thống kê Dashboard theo chi nhánh, khoảng ngày và trạng thái thanh toán)
CREATE INDEX IF NOT EXISTS "orders_branch_id_created_at_payment_status_idx"
ON "orders"("branch_id", "created_at", "payment_status");
