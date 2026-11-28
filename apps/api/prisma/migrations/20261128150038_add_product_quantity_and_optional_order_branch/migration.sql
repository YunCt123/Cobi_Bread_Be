-- AlterTable
ALTER TABLE "orders" ALTER COLUMN "branch_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "quantity" INTEGER NOT NULL DEFAULT 0;
