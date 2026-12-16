import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { BatchStatus, Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AvailabilityQueryDto } from './dto/availability-query.dto.js';
import { InventoryService } from './inventory.service.js';

describe('InventoryService', () => {
  let service: InventoryService;
  let realtimeMock: { emitInventoryUpdated: ReturnType<typeof vi.fn> };
  let prismaMock: {
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      groupBy: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    branch: { findUnique: ReturnType<typeof vi.fn> };
    product: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  const sampleBatch = {
    id: 'batch-1',
    branchId: 'branch-q7',
    productId: 'prod-1',
    batchCode: 'BATCH-001',
    quantity: 20,
    status: BatchStatus.AVAILABLE,
    receivedAt: null,
    receivedById: null,
    manufacturedAt: new Date('2026-11-28T00:00:00.000Z'),
    expiresAt: new Date('2026-12-03T00:00:00.000Z'),
  };

  beforeEach(() => {
    prismaMock = {
      inventoryBatch: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(),
        groupBy: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        delete: vi.fn(),
      },
      branch: { findUnique: vi.fn() },
      product: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
    };
    realtimeMock = {
      emitInventoryUpdated: vi.fn(),
    };
    service = new InventoryService(prismaMock as any, realtimeMock as any);
  });

  it('findBatches should enforce branchId for BRANCH_MANAGER', async () => {
    prismaMock.inventoryBatch.findMany.mockResolvedValue([sampleBatch]);

    await service.findBatches(
      { branchId: 'branch-other' },
      Role.BRANCH_MANAGER,
      'branch-q7',
    );

    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ branchId: 'branch-q7' }),
      }),
    );
  });

  it('createBatch should reject expiresAt <= manufacturedAt with BadRequestException', async () => {
    await expect(
      service.createBatch(
        {
          branchId: 'branch-q7',
          productId: 'prod-1',
          batchCode: 'B-ERR',
          quantity: 10,
          manufacturedAt: '2026-11-30',
          expiresAt: '2026-11-29',
        },
        Role.ADMIN,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('createBatch should forbid BRANCH_MANAGER from creating batch in another branch', async () => {
    await expect(
      service.createBatch(
        {
          branchId: 'branch-other',
          productId: 'prod-1',
          batchCode: 'B-OTHER',
          quantity: 10,
          manufacturedAt: '2026-11-28',
          expiresAt: '2026-12-02',
        },
        Role.BRANCH_MANAGER,
        'branch-q7',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('updateBatch should update quantity for matching branch', async () => {
    prismaMock.inventoryBatch.findUnique.mockResolvedValue(sampleBatch);
    prismaMock.inventoryBatch.update.mockResolvedValue({
      ...sampleBatch,
      quantity: 35,
    });

    const updated = await service.updateBatch(
      'batch-1',
      { quantity: 35 },
      Role.BRANCH_MANAGER,
      'branch-q7',
    );
    expect(updated.quantity).toBe(35);
  });

  it('removeBatch should forbid BRANCH_MANAGER from deleting batch of another branch', async () => {
    prismaMock.inventoryBatch.findUnique.mockResolvedValue(sampleBatch);

    await expect(
      service.removeBatch('batch-1', Role.BRANCH_MANAGER, 'branch-other'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('removeBatch should throw NotFoundException when batch does not exist', async () => {
    prismaMock.inventoryBatch.findUnique.mockResolvedValue(null);

    await expect(
      service.removeBatch('missing', Role.ADMIN),
    ).rejects.toThrow(NotFoundException);
  });

  it('removeBatch should delete batch cleanly', async () => {
    prismaMock.inventoryBatch.findUnique.mockResolvedValue(sampleBatch);
    prismaMock.inventoryBatch.delete.mockResolvedValue(sampleBatch);

    const res = await service.removeBatch('batch-1', Role.ADMIN);
    expect(res).toEqual({ deleted: true, id: 'batch-1' });
  });

  it('getAlerts should sync expired batches and return expiringBatches, expiredBatches, and lowStockProducts', async () => {
    const expiring = [sampleBatch];
    const expiredPending = [
      { ...sampleBatch, id: 'batch-exp', status: BatchStatus.EXPIRED },
    ];
    const lowStock = [
      { id: 'prod-low', name: 'Bánh Croissant', sku: 'CR-01', quantity: 5 },
    ];
    prismaMock.inventoryBatch.findMany
      .mockResolvedValueOnce([]) // syncExpiredBatches
      .mockResolvedValueOnce(expiring) // expiringBatches
      .mockResolvedValueOnce(expiredPending); // expiredBatches
    prismaMock.product.findMany.mockResolvedValue(lowStock);

    const result = await service.getAlerts();

    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: expect.objectContaining({
            gt: expect.any(Date),
            lte: expect.any(Date),
          }),
        }),
      }),
    );
    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: BatchStatus.EXPIRED,
          quantity: { gt: 0 },
        },
      }),
    );
    expect(prismaMock.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, quantity: { lte: 10 } },
      }),
    );
    expect(result.expiringBatches).toEqual(expiring);
    expect(result.expiredBatches).toEqual(expiredPending);
    expect(result.lowStockProducts).toEqual(lowStock);
    expect(result.generatedAt).toEqual(expect.any(String));
  });

  it('IN_TRANSIT batch should NOT count in getAvailability until receiveBatch marks it AVAILABLE', async () => {
    prismaMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
    });
    prismaMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      sku: 'CB-01',
      quantity: 20,
    });

    // 1. Trước khi nhận hàng (chỉ có lô IN_TRANSIT -> truy vấn status: AVAILABLE trả về [])
    prismaMock.inventoryBatch.findMany
      .mockResolvedValueOnce([]) // syncExpiredBatches
      .mockResolvedValueOnce([]); // active batches
    const beforeReceive = await service.getAvailability({
      branchId: 'branch-q7',
      productId: 'prod-1',
    });
    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-q7',
          productId: 'prod-1',
          status: BatchStatus.AVAILABLE,
        }),
      }),
    );
    expect(beforeReceive.totalAvailable).toBe(0);

    // 2. Quản lý chi nhánh xác nhận nhận hàng (IN_TRANSIT -> AVAILABLE)
    const inTransitBatch = { ...sampleBatch, status: BatchStatus.IN_TRANSIT };
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce(inTransitBatch);
    prismaMock.inventoryBatch.update.mockResolvedValueOnce({
      ...inTransitBatch,
      status: BatchStatus.AVAILABLE,
      receivedAt: new Date(),
      receivedById: 'mgr-q7',
    });

    const received = await service.receiveBatch(
      'batch-1',
      Role.BRANCH_MANAGER,
      'mgr-q7',
      'branch-q7',
    );
    expect(received.status).toBe(BatchStatus.AVAILABLE);
    expect(received.receivedById).toBe('mgr-q7');
    expect(realtimeMock.emitInventoryUpdated).toHaveBeenCalledWith({
      branchId: 'branch-q7',
      productId: 'prod-1',
      action: 'received',
    });

    // 3. Sau khi nhận hàng, tồn khả dụng được cộng 20
    prismaMock.inventoryBatch.findMany
      .mockResolvedValueOnce([]) // syncExpiredBatches
      .mockResolvedValueOnce([sampleBatch]); // active batches
    const afterReceive = await service.getAvailability({
      branchId: 'branch-q7',
      productId: 'prod-1',
    });
    expect(afterReceive.totalAvailable).toBe(20);
  });

  it('syncExpiredBatches should transition overdue AVAILABLE batches to EXPIRED and emit inventory:updated', async () => {
    prismaMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { id: 'batch-exp-1', branchId: 'branch-q7', productId: 'prod-1' },
    ]);
    prismaMock.inventoryBatch.updateMany.mockResolvedValueOnce({ count: 1 });

    const count = await service.syncExpiredBatches('branch-q7');

    expect(count).toBe(1);
    expect(prismaMock.inventoryBatch.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['batch-exp-1'] },
        status: BatchStatus.AVAILABLE,
      },
      data: {
        status: BatchStatus.EXPIRED,
      },
    });
    expect(realtimeMock.emitInventoryUpdated).toHaveBeenCalledWith({
      branchId: 'branch-q7',
      productId: 'prod-1',
      action: 'expired',
    });
  });

  it('disposeBatch should transition EXPIRED -> DISPOSED with audit fields and reject non-expired batches', async () => {
    const expiredBatch = {
      ...sampleBatch,
      id: 'batch-exp',
      status: BatchStatus.EXPIRED,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    };
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce(expiredBatch);
    prismaMock.inventoryBatch.update.mockResolvedValueOnce({
      ...expiredBatch,
      status: BatchStatus.DISPOSED,
      disposedAt: new Date(),
      disposedById: 'mgr-q7',
      disposalReason: 'Hết hạn sử dụng',
    });

    const disposed = await service.disposeBatch(
      'batch-exp',
      { reason: ' Hết hạn sử dụng ' },
      Role.BRANCH_MANAGER,
      'mgr-q7',
      'branch-q7',
    );
    expect(disposed.status).toBe(BatchStatus.DISPOSED);
    expect(disposed.disposedById).toBe('mgr-q7');
    expect(disposed.disposalReason).toBe('Hết hạn sử dụng');
    expect(realtimeMock.emitInventoryUpdated).toHaveBeenCalledWith({
      branchId: 'branch-q7',
      productId: 'prod-1',
      action: 'disposed',
    });

    // Reject AVAILABLE batch that has NOT expired yet -> 400
    const futureBatch = {
      ...sampleBatch,
      status: BatchStatus.AVAILABLE,
      expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    };
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce(futureBatch);
    await expect(
      service.disposeBatch(
        'batch-1',
        { reason: 'Hủy nhầm' },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);

    // Reject IN_TRANSIT -> 400
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce({
      ...sampleBatch,
      status: BatchStatus.IN_TRANSIT,
    });
    await expect(
      service.disposeBatch(
        'batch-1',
        { reason: 'Đang giao' },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);

    // Reject wrong branch for BRANCH_MANAGER -> 403
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce(expiredBatch);
    await expect(
      service.disposeBatch(
        'batch-exp',
        { reason: 'Hết hạn' },
        Role.BRANCH_MANAGER,
        'mgr-other',
        'branch-other',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('receiveBatch should forbid wrong branch (403) and reject already AVAILABLE batch (400)', async () => {
    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce({
      ...sampleBatch,
      status: BatchStatus.IN_TRANSIT,
    });
    await expect(
      service.receiveBatch(
        'batch-1',
        Role.BRANCH_MANAGER,
        'mgr-other',
        'branch-other',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.inventoryBatch.findUnique.mockResolvedValueOnce(sampleBatch);
    await expect(
      service.receiveBatch('batch-1', Role.ADMIN, 'admin-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('AvailabilityQueryDto should allow branchId + lang without productId and support productIds', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });

    const branchOnlyQuery = (await pipe.transform(
      { branchId: '7def3842-0cc6-4acf-8f23-dbafc5626786', lang: 'vi' },
      { type: 'query', metatype: AvailabilityQueryDto },
    )) as AvailabilityQueryDto;

    expect(branchOnlyQuery).toEqual({
      branchId: '7def3842-0cc6-4acf-8f23-dbafc5626786',
      lang: 'vi',
    });

    const multiProductQuery = (await pipe.transform(
      {
        branchId: '7def3842-0cc6-4acf-8f23-dbafc5626786',
        productIds: 'prod-1,prod-2',
        lang: 'en',
      },
      { type: 'query', metatype: AvailabilityQueryDto },
    )) as AvailabilityQueryDto;

    expect(multiProductQuery.productIds).toBe('prod-1,prod-2');
    expect(multiProductQuery.lang).toBe('en');
  });

  it('getAvailability without productId should aggregate AVAILABLE stock per product via groupBy', async () => {
    const earliest = new Date('2026-12-05T00:00:00.000Z');
    prismaMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      nameEn: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
    });
    prismaMock.inventoryBatch.groupBy.mockResolvedValue([
      {
        productId: 'prod-1',
        _sum: { quantity: 25 },
        _count: { _all: 2 },
        _min: { expiresAt: earliest },
      },
    ]);

    const res = await service.getAvailability({
      branchId: 'branch-q7',
      lang: 'vi',
    });

    expect(prismaMock.inventoryBatch.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['productId'],
        where: expect.objectContaining({
          branchId: 'branch-q7',
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: expect.any(Date) },
        }),
      }),
    );
    expect(res).toEqual({
      branchId: 'branch-q7',
      branchName: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      items: [
        {
          productId: 'prod-1',
          availableQty: 25,
          isOutOfStock: false,
          batchesCount: 2,
          earliestExpiry: earliest,
        },
      ],
      availabilityMap: {
        'prod-1': 25,
      },
    });
  });

  it('getAvailability with productIds should filter requested products and return 0 for out-of-stock / IN_TRANSIT-only products', async () => {
    prismaMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      nameEn: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
    });
    prismaMock.inventoryBatch.groupBy.mockResolvedValue([
      {
        productId: 'prod-1',
        _sum: { quantity: 10 },
        _count: { _all: 1 },
        _min: { expiresAt: new Date('2026-12-05T00:00:00.000Z') },
      },
    ]);

    const res = (await service.getAvailability({
      branchId: 'branch-q7',
      productIds: 'prod-1, prod-in-transit-only',
      lang: 'vi',
    })) as any;

    expect(prismaMock.inventoryBatch.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          productId: { in: ['prod-1', 'prod-in-transit-only'] },
          status: BatchStatus.AVAILABLE,
        }),
      }),
    );
    expect(res.availabilityMap).toEqual({
      'prod-1': 10,
      'prod-in-transit-only': 0,
    });
    expect(res.items[1]).toEqual({
      productId: 'prod-in-transit-only',
      availableQty: 0,
      isOutOfStock: true,
      batchesCount: 0,
      earliestExpiry: null,
    });
  });

  it('getAvailability should throw BadRequestException when branchId is missing', async () => {
    await expect(service.getAvailability({ lang: 'vi' })).rejects.toThrow(
      BadRequestException,
    );
  });
});
