import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  Role,
  StockReportStatus,
  StorageType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StaffService } from './staff.service.js';

describe('StaffService (Phase 2: Sales Report & Stock Reports)', () => {
  let service: StaffService;
  let prismaMock: {
    order: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
    branch: { findUnique: ReturnType<typeof vi.fn> };
    user: { findUnique: ReturnType<typeof vi.fn> };
    product: { findMany: ReturnType<typeof vi.fn> };
    stockReport: {
      create: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let ordersServiceMock: {
    createPosOrder: ReturnType<typeof vi.fn>;
    updateStatus: ReturnType<typeof vi.fn>;
  };
  let n8nMock: {
    emit: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prismaMock = {
      order: {
        count: vi.fn(),
        findMany: vi.fn(),
      },
      branch: { findUnique: vi.fn() },
      user: { findUnique: vi.fn() },
      product: { findMany: vi.fn() },
      stockReport: {
        create: vi.fn(),
        count: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    ordersServiceMock = {
      createPosOrder: vi.fn(),
      updateStatus: vi.fn(),
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    service = new StaffService(
      prismaMock as any,
      ordersServiceMock as any,
      n8nMock as any,
    );
  });

  it('getSalesReport should aggregate ONLY POS orders (staffId != null) of own branch and forbid other branches', async () => {
    await expect(
      service.getSalesReport(
        { branchId: 'branch-b', date: '2026-12-16' },
        Role.STAFF,
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-1',
        branchId: 'branch-a',
        staffId: 'staff-1',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.CASH,
        totalAmount: 90000,
        items: [
          {
            productId: 'prod-1',
            quantity: 3,
            unitPrice: 30000,
            product: {
              id: 'prod-1',
              sku: 'CB-01',
              name: 'Bánh Mì Kem Tươi',
              nameEn: 'Fresh Cream Bread',
            },
          },
        ],
      },
      {
        id: 'pos-2',
        branchId: 'branch-a',
        staffId: 'staff-2',
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        totalAmount: 80000,
        items: [
          {
            productId: 'prod-1',
            quantity: 1,
            unitPrice: 30000,
            product: {
              id: 'prod-1',
              sku: 'CB-01',
              name: 'Bánh Mì Kem Tươi',
              nameEn: 'Fresh Cream Bread',
            },
          },
          {
            productId: 'prod-2',
            quantity: 2,
            unitPrice: 25000,
            product: {
              id: 'prod-2',
              sku: 'CB-02',
              name: 'Bánh Mì Que',
              nameEn: 'Baguette Stick',
            },
          },
        ],
      },
    ]);

    const report = await service.getSalesReport(
      { date: '2026-12-16' },
      Role.STAFF,
      'branch-a',
    );

    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: { not: null },
          status: { not: OrderStatus.CANCELLED },
        }),
      }),
    );
    expect(report.branchId).toBe('branch-a');
    expect(report.summary.totalOrders).toBe(2);
    expect(report.summary.totalRevenue).toBe(170000);
    expect(report.summary.totalItemsSold).toBe(6);
    expect(report.summary.paymentMethodBreakdown.CASH).toEqual({
      orders: 1,
      revenue: 90000,
    });
    expect(report.summary.paymentMethodBreakdown.BANK_TRANSFER).toEqual({
      orders: 1,
      revenue: 80000,
    });
    expect(report.productsSold).toEqual([
      expect.objectContaining({
        productId: 'prod-1',
        quantitySold: 4,
        revenue: 120000,
      }),
      expect.objectContaining({
        productId: 'prod-2',
        quantitySold: 2,
        revenue: 50000,
      }),
    ]);
  });

  it('createStockReport should forbid STAFF sending report for another branch and emit n8n staff-stock-report for own branch', async () => {
    await expect(
      service.createStockReport(
        {
          branchId: 'branch-b',
          items: [{ productId: 'prod-1', remainingQty: 3, restockQty: 15 }],
        },
        'staff-a',
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      name: 'Cobi Bread Tower',
      nameEn: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      address: '69 Hoàng Văn Thái, Q7',
    });
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'staff-a',
      fullName: 'Nhân viên Lan',
      email: 'lan@cobibread.com',
      phone: '0909111222',
    });
    prismaMock.product.findMany.mockResolvedValueOnce([
      {
        id: 'prod-1',
        sku: 'CB-01',
        name: 'Bánh Mì Kem Tươi',
        nameEn: 'Fresh Cream Bread',
        storageType: StorageType.FRESH,
      },
    ]);
    prismaMock.stockReport.create.mockImplementationOnce(async ({ data }) => ({
      id: 'report-1',
      ...data,
      createdAt: new Date('2026-12-16T09:00:00.000Z'),
      branch: {
        id: 'branch-a',
        name: 'Cobi Bread Tower',
        nameEn: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
      },
      staff: {
        id: 'staff-a',
        fullName: 'Nhân viên Lan',
        email: 'lan@cobibread.com',
        phone: '0909111222',
      },
    }));

    const created = await service.createStockReport(
      {
        items: [
          {
            productId: 'prod-1',
            remainingQty: 4,
            restockQty: 20,
            note: 'Cần bổ sung ca chiều',
          },
        ],
        note: 'Báo tồn cuối ca sáng',
      },
      'staff-a',
      'branch-a',
    );

    expect(created.branchId).toBe('branch-a');
    expect(created.status).toBe(StockReportStatus.NEW);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'staff-stock-report',
      expect.objectContaining({
        event: 'staff-stock-report',
        reportId: 'report-1',
        note: 'Báo tồn cuối ca sáng',
        branch: expect.objectContaining({ id: 'branch-a', name: 'Cobi Bread Tower' }),
        staff: expect.objectContaining({ id: 'staff-a', fullName: 'Nhân viên Lan' }),
        items: [
          expect.objectContaining({
            productId: 'prod-1',
            sku: 'CB-01',
            remainingQty: 4,
            restockQty: 20,
          }),
        ],
      }),
    );
  });

  it('createStockReport should reject missing productIds with 400 BadRequestException', async () => {
    prismaMock.branch.findUnique.mockResolvedValueOnce({ id: 'branch-a' });
    prismaMock.user.findUnique.mockResolvedValueOnce({ id: 'staff-a' });
    prismaMock.product.findMany.mockResolvedValueOnce([]);

    await expect(
      service.createStockReport(
        { items: [{ productId: 'missing-prod', remainingQty: 0 }] },
        'staff-a',
        'branch-a',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('markStockReportAsRead should allow BRANCH_MANAGER on own branch and forbid other branches', async () => {
    prismaMock.stockReport.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.markStockReportAsRead('missing', Role.ADMIN, 'admin-1', null),
    ).rejects.toThrow(NotFoundException);

    prismaMock.stockReport.findUnique.mockResolvedValueOnce({
      id: 'rep-other',
      branchId: 'branch-b',
      status: StockReportStatus.NEW,
      readAt: null,
      readById: null,
    });
    await expect(
      service.markStockReportAsRead(
        'rep-other',
        Role.BRANCH_MANAGER,
        'mgr-a',
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.stockReport.findUnique.mockResolvedValueOnce({
      id: 'rep-own',
      branchId: 'branch-a',
      status: StockReportStatus.NEW,
      readAt: null,
      readById: null,
    });
    prismaMock.stockReport.update.mockResolvedValueOnce({
      id: 'rep-own',
      branchId: 'branch-a',
      status: StockReportStatus.READ,
      readById: 'mgr-a',
    });

    const updated = await service.markStockReportAsRead(
      'rep-own',
      Role.BRANCH_MANAGER,
      'mgr-a',
      'branch-a',
    );
    expect(updated.status).toBe(StockReportStatus.READ);
    expect(updated.readById).toBe('mgr-a');
  });

  it('Mục 2: STAFF sales report & POS order list only return own orders with staffName; Manager sees all staff & filters by staffId', async () => {
    // 1. STAFF calling getSalesReport with another staffId -> 403
    await expect(
      service.getSalesReport(
        { date: '2026-12-17', staffId: 'staff-other' },
        Role.STAFF,
        'branch-a',
        'staff-me',
      ),
    ).rejects.toThrow(ForbiddenException);

    // 2. STAFF calling getSalesReport scopes strictly to staffId: 'staff-me'
    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-me-1',
        orderCode: 'POS-20261217-1001',
        branchId: 'branch-a',
        staffId: 'staff-me',
        staff: { id: 'staff-me', fullName: 'Nguyễn Lan', email: 'lan@cobi.vn' },
        status: OrderStatus.DELIVERED,
        paymentMethod: PaymentMethod.CASH,
        paymentStatus: 'PAID',
        totalAmount: 60000,
        createdAt: new Date('2026-12-17T08:00:00.000Z'),
        items: [
          {
            productId: 'prod-1',
            quantity: 2,
            unitPrice: 30000,
            product: { id: 'prod-1', sku: 'CB-01', name: 'Bánh Mì Kem', nameEn: null },
          },
        ],
      },
    ]);

    const staffReport = await service.getSalesReport(
      { date: '2026-12-17' },
      Role.STAFF,
      'branch-a',
      'staff-me',
    );
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: 'staff-me',
        }),
      }),
    );
    expect(staffReport.orders[0].staffName).toBe('Nguyễn Lan');
    expect(staffReport.staffBreakdown).toEqual([
      expect.objectContaining({
        staffId: 'staff-me',
        staffName: 'Nguyễn Lan',
        totalOrders: 1,
        totalRevenue: 60000,
      }),
    ]);

    // 3. STAFF calling listPosOrders only sees own orders, blocked on another staffId
    await expect(
      service.listPosOrders(
        { staffId: 'staff-other' },
        Role.STAFF,
        'staff-me',
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.count.mockResolvedValueOnce(1);
    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-me-1',
        orderCode: 'POS-20261217-1001',
        staffId: 'staff-me',
        staff: { id: 'staff-me', fullName: 'Nguyễn Lan', email: 'lan@cobi.vn' },
        items: [{ productId: 'prod-1', quantity: 2, unitPrice: 30000 }],
      },
    ]);
    const ownList = await service.listPosOrders(
      {},
      Role.STAFF,
      'staff-me',
      'branch-a',
    );
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: 'staff-me',
        }),
      }),
    );
    expect(ownList.data[0].staffName).toBe('Nguyễn Lan');

    // 4. BRANCH_MANAGER calling listPosOrders can filter by specific staffId
    prismaMock.order.count.mockResolvedValueOnce(1);
    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-other-1',
        orderCode: 'POS-20261217-1002',
        staffId: 'staff-other',
        staff: { id: 'staff-other', fullName: 'Trần Hùng', email: 'hung@cobi.vn' },
        items: [{ productId: 'prod-1', quantity: 1, unitPrice: 30000 }],
      },
    ]);
    const mgrList = await service.listPosOrders(
      { staffId: 'staff-other' },
      Role.BRANCH_MANAGER,
      'mgr-a',
      'branch-a',
    );
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: 'staff-other',
        }),
      }),
    );
    expect(mgrList.data[0].staffName).toBe('Trần Hùng');
  });

  it('Mục 2: STAFF in same branch can view each other stock reports (read-only) but cannot mark as read (403)', async () => {
    prismaMock.stockReport.count.mockResolvedValueOnce(2);
    prismaMock.stockReport.findMany.mockResolvedValueOnce([
      {
        id: 'rep-1',
        branchId: 'branch-a',
        staffId: 'staff-1',
        staff: { id: 'staff-1', fullName: 'Nguyễn Lan', email: 'lan@cobi.vn', phone: '0901' },
        status: StockReportStatus.NEW,
      },
      {
        id: 'rep-2',
        branchId: 'branch-a',
        staffId: 'staff-2',
        staff: { id: 'staff-2', fullName: 'Trần Hùng', email: 'hung@cobi.vn', phone: '0902' },
        status: StockReportStatus.READ,
      },
    ]);

    const sharedReports = await service.listStockReports(
      {},
      Role.STAFF,
      'branch-a',
    );

    // Filtered by branchId ONLY (NOT staffId) -> all staff in branch share read access
    expect(prismaMock.stockReport.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { branchId: 'branch-a' },
      }),
    );
    expect(sharedReports.data).toHaveLength(2);
    expect(sharedReports.data[0].staffName).toBe('Nguyễn Lan');
    expect(sharedReports.data[1].staffName).toBe('Trần Hùng');

    // STAFF cannot mark stock report as read -> 403
    await expect(
      service.markStockReportAsRead('rep-2', Role.STAFF, 'staff-1', 'branch-a'),
    ).rejects.toThrow(ForbiddenException);
  });
});
