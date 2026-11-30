import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InventoryService } from './inventory.service.js';

describe('InventoryService', () => {
  let service: InventoryService;
  let prismaMock: {
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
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
    manufacturedAt: new Date('2026-11-28T00:00:00.000Z'),
    expiresAt: new Date('2026-12-03T00:00:00.000Z'),
  };

  beforeEach(() => {
    prismaMock = {
      inventoryBatch: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      branch: { findUnique: vi.fn() },
      product: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
      },
    };
    service = new InventoryService(prismaMock as any);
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

  it('getAlerts should return expiring batches (<= 2 days) and active low-stock products (<= 10)', async () => {
    const expiring = [sampleBatch];
    const lowStock = [
      { id: 'prod-low', name: 'Bánh Croissant', sku: 'CR-01', quantity: 5 },
    ];
    prismaMock.inventoryBatch.findMany.mockResolvedValue(expiring);
    prismaMock.product.findMany.mockResolvedValue(lowStock);

    const result = await service.getAlerts();

    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          quantity: { gt: 0 },
          expiresAt: expect.objectContaining({
            gte: expect.any(Date),
            lte: expect.any(Date),
          }),
        }),
      }),
    );
    expect(prismaMock.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isActive: true, quantity: { lte: 10 } },
      }),
    );
    expect(result.expiringBatches).toEqual(expiring);
    expect(result.lowStockProducts).toEqual(lowStock);
    expect(result.generatedAt).toEqual(expect.any(String));
  });
});
