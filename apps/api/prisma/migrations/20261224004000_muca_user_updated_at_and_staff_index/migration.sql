-- Additive migration for Muc A: User.updated_at and composite index for manager staff listing
-- DO NOT auto-run on shared Neon DB without user approval.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "users_branch_id_role_is_active_idx"
  ON "users"("branch_id", "role", "is_active");
