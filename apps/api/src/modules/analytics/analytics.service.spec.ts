import {
  BatchStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
  StorageType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnalyticsService,
  TOP_PRODUCTS_CRITERIA,
} from './analytics.service.js';

describe('AnalyticsService (BE-4 & BE-6)', () => {
  let service: AnalyticsService;
  let prismaMock: {
    order: {
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
    };
    trafficLog: {
      findMany: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    branch: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    category: {
      findMany: ReturnType<typeof vi.fn>;
    };
    inventoryBatch: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prismaMock = {
      order: {
        findMany: vi.fn(),
        count: vi.fn(),
      },
      trafficLog: {
        findMany: vi.fn(),
        create: vi.fn(),
      },
      branch: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      category: {
        findMany: vi.fn(),
      },
      inventoryBatch: {
        count: vi.fn(),
        findMany: vi.fn(),
      },
    };
    service = new AnalyticsService(prismaMock as any);
  });

  it('getAdminOverview should compute Top 5 strictly from DELIVERED/PAID non-cancelled orders and include dashboard breakdowns', async () => {
    const now = new Date();
    const makeProduct = (id: string, name: string, catId = 'cat-1') => ({
      id,
      sku: `SKU-${id}`,
      name,
      nameEn: name,
      images: [`https://img/${id}.jpg`],
      categoryId: catId,
      category: { id: catId, name: 'Bánh Tươi', nameEn: 'Fresh' },
    });

    prismaMock.order.findMany.mockResolvedValue([
      // 1. DELIVERED -> ĐƯỢC tính vào Top 5
      {
        id: 'o-delivered',
        branchId: 'b-1',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.PAID,
        totalAmount: 200000,
        createdAt: now,
        items: [
          { quantity: 4, unitPrice: 30000, product: makeProduct('p1', 'Kem Tươi') },
          { quantity: 2, unitPrice: 40000, product: makeProduct('p2', 'Croissant') },
        ],
      },
      // 2. PAID (chưa giao nhưng đã thanh toán VNPAY) -> ĐƯỢC tính vào Top 5
      {
        id: 'o-paid',
        branchId: 'b-1',
        status: OrderStatus.PAID,
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.PAID,
        totalAmount: 150000,
        createdAt: now,
        items: [
          { quantity: 5, unitPrice: 30000, product: makeProduct('p2', 'Croissant') },
        ],
      },
      // 3. PENDING + UNPAID -> KHÔNG được tính vào Top 5!
      {
        id: 'o-pending',
        branchId: 'b-1',
        status: OrderStatus.PENDING,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.UNPAID,
        totalAmount: 900000,
        createdAt: now,
        items: [
          { quantity: 30, unitPrice: 30000, product: makeProduct('p3', 'Chưa thanh toán') },
        ],
      },
      // 4. CANCELLED -> KHÔNG được tính vào Top 5 hay doanh thu!
      {
        id: 'o-cancelled',
        branchId: 'b-1',
        status: OrderStatus.CANCELLED,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.REFUNDED,
        totalAmount: 600000,
        createdAt: now,
        items: [
          { quantity: 20, unitPrice: 30000, product: makeProduct('p4', 'Đã hủy') },
        ],
      },
    ]);
    prismaMock.trafficLog.findMany.mockResolvedValue([{ createdAt: now }]);
    prismaMock.branch.findMany.mockResolvedValue([
      { id: 'b-1', name: 'Cobi Tower', nameEn: 'Cobi Tower', region: 'Hồ Chí Minh' },
    ]);
    prismaMock.category.findMany.mockResolvedValue([
      { id: 'cat-1', name: 'Bánh Tươi', nameEn: 'Fresh' },
    ]);
    prismaMock.inventoryBatch.count
      .mockResolvedValueOnce(3) // expiringSoonBatchesCount
      .mockResolvedValueOnce(2); // expiredBatchesCount
    prismaMock.order.count.mockResolvedValue(1);

    const res = await service.getAdminOverview({ range: '7d' });

    expect(res.topProductsCriteria).toBe(TOP_PRODUCTS_CRITERIA);
    // p2 = 2 + 5 = 7 cái (hạng 1), p1 = 4 cái (hạng 2); p3 (PENDING/UNPAID) & p4 (CANCELLED) bị loại hoàn toàn!
    expect(res.topProducts).toHaveLength(2);
    expect(res.topProducts[0]).toEqual(
      expect.objectContaining({
        productId: 'p2',
        quantitySold: 7,
        revenue: 230000,
      }),
    );
    expect(res.topProducts[1]).toEqual(
      expect.objectContaining({
        productId: 'p1',
        quantitySold: 4,
        revenue: 120000,
      }),
    );

    // Kiểm tra các field Dashboard mở rộng (BE-6)
    expect(res.kpis.expiredBatchesCount).toBe(2);
    expect(res.kpis.completedOrdersCount).toBe(1);
    expect(res.kpis.paidOrdersCount).toBe(2);
    expect(res.kpis.cancelledOrdersCount).toBe(1);
    expect(res.branchComparison[0].region).toBe('Hồ Chí Minh');
    expect(res.categoryBreakdown[0].categoryId).toBe('cat-1');
    expect(res.orderStatusBreakdown.find((s) => s.status === OrderStatus.DELIVERED)?.count).toBe(1);
    expect(res.paymentMethodBreakdown.find((p) => p.paymentMethod === PaymentMethod.BANK_TRANSFER)?.revenue).toBe(150000);
    expect(prismaMock.inventoryBatch.count).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({ status: BatchStatus.AVAILABLE }),
      }),
    );
  });

  it('getBranchOverview should filter AVAILABLE stock and apply same Top 5 criteria', async () => {
    const now = new Date();
    prismaMock.order.findMany.mockResolvedValue([
      {
        id: 'o-1',
        branchId: 'b-q7',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.PAID,
        totalAmount: 90000,
        createdAt: now,
        items: [
          {
            quantity: 3,
            unitPrice: 30000,
            product: {
              id: 'p1',
              sku: 'SKU-1',
              name: 'Bánh Tươi',
              nameEn: 'Fresh',
              storageType: StorageType.FRESH,
              images: [],
            },
          },
        ],
      },
    ]);
    prismaMock.order.count.mockResolvedValue(0);
    prismaMock.inventoryBatch.count
      .mockResolvedValueOnce(1) // expiringSoon
      .mockResolvedValueOnce(4); // expired
    prismaMock.inventoryBatch.findMany.mockResolvedValue([
      { quantity: 15, product: { storageType: StorageType.FRESH } },
    ]);
    prismaMock.branch.findUnique.mockResolvedValue({
      id: 'b-q7',
      name: 'Cobi Tower',
      nameEn: 'Cobi Tower',
    });

    const res = await service.getBranchOverview(
      { range: '7d' },
      Role.BRANCH_MANAGER,
      'b-q7',
    );

    expect(res.kpis.expiredBatchesCount).toBe(4);
    expect(res.topProducts).toHaveLength(1);
    expect(res.topProducts[0].quantitySold).toBe(3);
    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: BatchStatus.AVAILABLE }),
      }),
    );
  });
});
