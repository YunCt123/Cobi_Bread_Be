import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  BatchStatus,
  DeliveryType,
  OrderSource,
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

  it('Mục 6: source filter (all | retail | pos | b2b) partitions revenue accurately (all = retail + pos + b2b) and excludes unpaid BANK_TRANSFER', async () => {
    const now = new Date();
    const dataset = [
      // RETAIL COD -> 100,000 (counted)
      {
        id: 'o-retail',
        branchId: 'b-1',
        source: OrderSource.RETAIL,
        status: OrderStatus.PENDING,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.UNPAID,
        deliveryType: DeliveryType.EXPRESS_NOW,
        totalAmount: 100000,
        createdAt: now,
        items: [],
      },
      // POS CASH (legacy infer via staffId when source omitted) -> 150,000 (counted)
      {
        id: 'o-pos',
        branchId: 'b-1',
        staffId: 'staff-1',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.CASH,
        paymentStatus: PaymentStatus.PAID,
        deliveryType: DeliveryType.PICKUP,
        totalAmount: 150000,
        createdAt: now,
        items: [],
      },
      // B2B PAID BANK_TRANSFER -> 400,000 (counted)
      {
        id: 'o-b2b-paid',
        branchId: 'b-1',
        source: OrderSource.B2B,
        status: OrderStatus.PAID,
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.PAID,
        deliveryType: DeliveryType.SCHEDULED,
        totalAmount: 400000,
        createdAt: now,
        items: [],
      },
      // B2B UNPAID BANK_TRANSFER (abandoned VNPAY) -> 999,000 (EXCLUDED from revenue!)
      {
        id: 'o-b2b-unpaid-bank',
        branchId: 'b-1',
        source: OrderSource.B2B,
        status: OrderStatus.PENDING,
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.UNPAID,
        deliveryType: DeliveryType.EXPRESS_NOW,
        totalAmount: 999000,
        createdAt: now,
        items: [],
      },
    ];

    prismaMock.order.findMany.mockResolvedValue(dataset);
    prismaMock.trafficLog.findMany.mockResolvedValue([]);
    prismaMock.branch.findMany.mockResolvedValue([
      { id: 'b-1', name: 'Cobi Tower', nameEn: 'Cobi Tower', region: 'Hồ Chí Minh' },
    ]);
    prismaMock.category.findMany.mockResolvedValue([]);
    prismaMock.inventoryBatch.count.mockResolvedValue(0);
    prismaMock.order.count.mockResolvedValue(2);

    const allRes = await service.getAdminOverview({ range: '7d', source: 'all' });
    const retailRes = await service.getAdminOverview({ range: '7d', source: 'retail' });
    const posRes = await service.getAdminOverview({ range: '7d', source: 'pos' });
    const b2bRes = await service.getAdminOverview({ range: '7d', source: 'b2b' });

    expect(retailRes.kpis.totalRevenue).toBe(100000);
    expect(posRes.kpis.totalRevenue).toBe(150000);
    expect(b2bRes.kpis.totalRevenue).toBe(400000);
    expect(allRes.kpis.totalRevenue).toBe(650000);
    expect(allRes.kpis.totalRevenue).toBe(
      retailRes.kpis.totalRevenue +
        posRes.kpis.totalRevenue +
        b2bRes.kpis.totalRevenue,
    );
    expect(allRes.sourceBreakdown).toEqual(
      expect.objectContaining({
        all: expect.objectContaining({ revenue: 650000, orders: 4 }),
        retail: expect.objectContaining({ revenue: 100000, orders: 1 }),
        pos: expect.objectContaining({ revenue: 150000, orders: 1 }),
        b2b: expect.objectContaining({ revenue: 400000, orders: 2 }),
      }),
    );

    const lastDay = allRes.revenueSeries[allRes.revenueSeries.length - 1];
    expect(lastDay.retailRevenue).toBe(100000);
    expect(lastDay.posRevenue).toBe(150000);
    expect(lastDay.b2bRevenue).toBe(400000);
    expect(lastDay.revenue).toBe(650000);
  });

  it('Mục 7: per-branch admin dashboard equals sum of branches, supports combined branchId+source, throws 404 on invalid branchId, and enforces RBAC', async () => {
    const now = new Date();
    const branches = [
      { id: 'b-q7', name: 'Cobi Tower Q7', nameEn: 'Cobi Tower Q7', region: 'Hồ Chí Minh' },
      { id: 'b-hn', name: 'Go! Thăng Long', nameEn: 'Go! Thang Long', region: 'Hà Nội' },
    ];
    const allOrders = [
      {
        id: 'o-q7-retail',
        orderCode: 'CB-20261219-0001',
        branchId: 'b-q7',
        source: OrderSource.RETAIL,
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.PAID,
        deliveryType: DeliveryType.EXPRESS_NOW,
        totalAmount: 120000,
        createdAt: now,
        items: [],
      },
      {
        id: 'o-q7-pos',
        orderCode: 'POS-20261219-0002',
        branchId: 'b-q7',
        source: OrderSource.POS,
        staffId: 'staff-q7',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.CASH,
        paymentStatus: PaymentStatus.PAID,
        deliveryType: DeliveryType.PICKUP,
        totalAmount: 80000,
        createdAt: now,
        items: [],
      },
      {
        id: 'o-hn-b2b',
        orderCode: 'CB-20261219-0003',
        branchId: 'b-hn',
        source: OrderSource.B2B,
        status: OrderStatus.PAID,
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.PAID,
        deliveryType: DeliveryType.SCHEDULED,
        totalAmount: 350000,
        createdAt: now,
        items: [],
      },
    ];

    prismaMock.order.findMany.mockImplementation(async (args: any) => {
      const bid = args?.where?.branchId;
      return bid ? allOrders.filter((o) => o.branchId === bid) : allOrders;
    });
    prismaMock.trafficLog.findMany.mockResolvedValue([]);
    prismaMock.branch.findMany.mockResolvedValue(branches);
    prismaMock.category.findMany.mockResolvedValue([]);
    prismaMock.inventoryBatch.count.mockResolvedValue(0);
    prismaMock.inventoryBatch.findMany.mockResolvedValue([]);
    prismaMock.order.count.mockResolvedValue(0);

    // 1. Tổng hợp ('all' và không truyền) = tổng từng chi nhánh
    const totalOmitted = await service.getAdminOverview({ range: '30d' });
    const totalAll = await service.getAdminOverview({
      range: '30d',
      branchId: 'all',
    });
    const q7Res = await service.getAdminOverview({
      range: '30d',
      branchId: 'b-q7',
    });
    const hnRes = await service.getAdminOverview({
      range: '30d',
      branchId: 'b-hn',
    });

    expect(totalOmitted.kpis.totalRevenue).toBe(550000);
    expect(totalAll.kpis.totalRevenue).toBe(550000);
    expect(q7Res.kpis.totalRevenue).toBe(200000);
    expect(hnRes.kpis.totalRevenue).toBe(350000);
    expect(totalAll.kpis.totalRevenue).toBe(
      q7Res.kpis.totalRevenue + hnRes.kpis.totalRevenue,
    );
    expect(q7Res.selectedBranch?.name).toBe('Cobi Tower Q7');
    expect(q7Res.recentOrders).toHaveLength(2);

    // 2. Kết hợp đồng thời branchId + source (Cobi Tower Q7 + chỉ POS = 80,000)
    const q7PosOnly = await service.getAdminOverview({
      range: '30d',
      branchId: 'b-q7',
      source: 'pos',
    });
    expect(q7PosOnly.kpis.totalRevenue).toBe(80000);
    expect(q7PosOnly.kpis.totalOrders).toBe(1);
    expect(q7PosOnly.recentOrders[0].orderCode).toBe('POS-20261219-0002');

    // 3. branchId không tồn tại -> 404 NotFoundException (không trả 0 im lặng)
    await expect(
      service.getAdminOverview({ range: '30d', branchId: 'non-existent-branch' }),
    ).rejects.toThrow(NotFoundException);

    // 4. Phân quyền: BRANCH_MANAGER hỏi chi nhánh khác -> 403; STAFF gọi getBranchOverview -> 403
    await expect(
      service.getBranchOverview(
        { range: '30d', branchId: 'b-hn' },
        Role.BRANCH_MANAGER,
        'b-q7',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.getBranchOverview(
        { range: '30d', branchId: 'b-q7' },
        Role.STAFF,
        'b-q7',
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
