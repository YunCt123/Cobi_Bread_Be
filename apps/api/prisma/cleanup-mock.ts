import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const KEEP_ADMIN_EMAIL = 'admin@cobibread.com';

async function main() {
  console.log('🧹 Bắt đầu dọn sạch dữ liệu ảo trong database Cobi Bread...');

  const summary = await prisma.$transaction(async (tx) => {
    const deletedOrderItems = await tx.orderItem.deleteMany();
    const deletedOrders = await tx.order.deleteMany();
    const deletedInventoryBatches = await tx.inventoryBatch.deleteMany();
    const deletedTrafficLogs = await tx.trafficLog.deleteMany();
    const deletedUsers = await tx.user.deleteMany({
      where: {
        email: {
          not: KEEP_ADMIN_EMAIL,
        },
      },
    });
    const deletedProducts = await tx.product.deleteMany();

    const [remainingBranches, remainingCategories, remainingUsers] =
      await Promise.all([
        tx.branch.count(),
        tx.category.count(),
        tx.user.findMany({
          select: { id: true, email: true, role: true },
        }),
      ]);

    return {
      deleted: {
        orderItems: deletedOrderItems.count,
        orders: deletedOrders.count,
        inventoryBatches: deletedInventoryBatches.count,
        trafficLogs: deletedTrafficLogs.count,
        users: deletedUsers.count,
        products: deletedProducts.count,
      },
      remaining: {
        branches: remainingBranches,
        categories: remainingCategories,
        users: remainingUsers,
      },
    };
  });

  console.log('📊 Đã xóa các bản ghi dữ liệu ảo:');
  console.log(`  - OrderItem: ${summary.deleted.orderItems}`);
  console.log(`  - Order: ${summary.deleted.orders}`);
  console.log(`  - InventoryBatch: ${summary.deleted.inventoryBatches}`);
  console.log(`  - TrafficLog: ${summary.deleted.trafficLogs}`);
  console.log(`  - User (ngoài ${KEEP_ADMIN_EMAIL}): ${summary.deleted.users}`);
  console.log(`  - Product: ${summary.deleted.products}`);

  console.log('\n✅ Dữ liệu nền tảng được giữ lại:');
  console.log(`  - Branch: ${summary.remaining.branches}`);
  console.log(`  - Category: ${summary.remaining.categories}`);
  console.log(
    `  - User còn lại: ${summary.remaining.users.map((u) => `${u.email} (${u.role})`).join(', ') || 'Không có'}`,
  );
}

main()
  .catch((error) => {
    console.error('❌ Lỗi khi dọn dữ liệu ảo:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
