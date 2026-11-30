import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DeliveryType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
  StorageType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  let service: OrdersService;
  let n8nMock: { emit: ReturnType<typeof vi.fn> };
  let txMock: {
    branch: { findUnique: ReturnType<typeof vi.fn> };
    product: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    orderItem: {
      update: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    order: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    branch: { findUnique: ReturnType<typeof vi.fn> };
    order: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      branch: { findUnique: vi.fn() },
      product: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      inventoryBatch: {
        findMany: vi.fn(),
        update: vi.fn(),
      },
      orderItem: {
        update: vi.fn(),
        create: vi.fn(),
      },
      order: {
        create: vi.fn(),
        update: vi.fn(),
      },
    };
    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<any>) =>
        cb(txMock),
      ),
      branch: { findUnique: vi.fn() },
      order: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    service = new OrdersService(prismaMock as any, n8nMock as any);
  });

  it('createOrder should allow placing order WITHOUT branchId and without blocking on stock', async () => {
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      quantity: 0,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.order.create.mockImplementation(async ({ data }) => ({
      id: 'order-1',
      ...data,
      items: [
        {
          productId: 'prod-1',
          quantity: 5,
          unitPrice: 30000,
          product: {
            id: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            storageType: StorageType.FRESH,
          },
        },
      ],
      branch: null,
    }));

    const order = await service.createOrder(
      {
        items: [{ productId: 'prod-1', quantity: 5 }],
        paymentMethod: PaymentMethod.COD,
        deliveryType: DeliveryType.EXPRESS_NOW,
        shippingAddress: { address: '69 Hoàng Văn Thái' },
      },
      'cust-1',
    );

    expect(order.branchId).toBeNull();
    expect(order.status).toBe(OrderStatus.PENDING);
    expect(order.totalAmount).toBe(150000);
    expect(txMock.inventoryBatch.update).not.toHaveBeenCalled();
    expect(txMock.product.update).not.toHaveBeenCalled();
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({
        event: 'order-created',
        orderId: 'order-1',
        hasFreshItems: true,
        hasFrozenItems: false,
      }),
    );
  });

  it('findAll for BRANCH_MANAGER should include own branch orders AND unassigned orders (branchId: null)', async () => {
    prismaMock.order.findMany.mockResolvedValue([]);

    await service.findAll({}, Role.BRANCH_MANAGER, 'branch-q7');

    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ branchId: 'branch-q7' }, { branchId: null }],
        }),
      }),
    );
  });

  it('assignBranch should allow ADMIN to assign any branch and BRANCH_MANAGER to claim unassigned order', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      branchId: null,
      status: OrderStatus.PENDING,
    });
    prismaMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
    });
    prismaMock.order.update.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-q7',
    });

    const assigned = await service.assignBranch(
      'order-1',
      {},
      Role.BRANCH_MANAGER,
      'branch-q7',
    );

    expect(assigned.branchId).toBe('branch-q7');
  });

  it('assignBranch should forbid BRANCH_MANAGER from assigning to another branch', async () => {
    await expect(
      service.assignBranch(
        'order-1',
        { branchId: 'branch-hanoi' },
        Role.BRANCH_MANAGER,
        'branch-q7',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('updateStatus -> CONFIRMED should deduct Product.quantity when no FEFO batches exist', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: null, quantity: 3, unitPrice: 30000 }],
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      quantity: 10,
    });
    txMock.inventoryBatch.findMany.mockResolvedValue([]);
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CONFIRMED,
    });

    const confirmed = await service.updateStatus(
      'order-1',
      { status: OrderStatus.CONFIRMED },
      Role.BRANCH_MANAGER,
      'mgr-1',
      'branch-q7',
    );

    expect(txMock.product.update).toHaveBeenCalledWith({
      where: { id: 'prod-1' },
      data: { quantity: { decrement: 3 } },
    });
    expect(confirmed.status).toBe(OrderStatus.CONFIRMED);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-status',
      expect.objectContaining({
        event: 'order-status',
        orderId: 'order-1',
        previousStatus: OrderStatus.PENDING,
        status: OrderStatus.CONFIRMED,
      }),
    );
  });

  it('updateStatus -> CONFIRMED should deduct FEFO InventoryBatch when batches exist', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: null, quantity: 4, unitPrice: 30000 }],
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      quantity: 10,
    });
    txMock.inventoryBatch.findMany.mockResolvedValue([
      { id: 'batch-exp-1', quantity: 2 },
      { id: 'batch-exp-2', quantity: 5 },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.orderItem.update.mockResolvedValue({});
    txMock.orderItem.create.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CONFIRMED,
    });

    await service.updateStatus(
      'order-1',
      { status: OrderStatus.CONFIRMED },
      Role.ADMIN,
      'admin-1',
    );

    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'batch-exp-1' },
      data: { quantity: { decrement: 2 } },
    });
    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'batch-exp-2' },
      data: { quantity: { decrement: 2 } },
    });
    expect(txMock.orderItem.update).toHaveBeenCalledWith({
      where: { id: 'oi-1' },
      data: { batchId: 'batch-exp-1', quantity: 2 },
    });
    expect(txMock.orderItem.create).toHaveBeenCalled();
  });

  it('updateStatus -> CONFIRMED should throw BadRequestException if both batches and Product.quantity are insufficient', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: null,
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: null, quantity: 10, unitPrice: 30000 }],
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      quantity: 2,
    });

    await expect(
      service.updateStatus(
        'order-1',
        { status: OrderStatus.CONFIRMED },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('updateStatus -> CANCELLED should allow CUSTOMER on PENDING order without touching stock', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: null,
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: null, quantity: 3 }],
    });
    txMock.order.update.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
    });

    const updated = await service.updateStatus(
      'order-1',
      { status: OrderStatus.CANCELLED },
      Role.CUSTOMER,
      'cust-1',
    );

    expect(txMock.inventoryBatch.update).not.toHaveBeenCalled();
    expect(txMock.product.update).not.toHaveBeenCalled();
    expect(updated.status).toBe(OrderStatus.CANCELLED);
  });

  it('updateStatus -> CANCELLED on CONFIRMED order should restore Product.quantity and InventoryBatch', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.CONFIRMED,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 3 }],
    });
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValue({
      id: 'order-1',
      status: OrderStatus.CANCELLED,
    });

    await service.updateStatus(
      'order-1',
      { status: OrderStatus.CANCELLED },
      Role.ADMIN,
      'admin-1',
    );

    expect(txMock.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-1' },
      data: { quantity: { increment: 3 } },
    });
    expect(txMock.product.update).toHaveBeenCalledWith({
      where: { id: 'prod-1' },
      data: { quantity: { increment: 3 } },
    });
  });

  it('findOne should throw NotFoundException if order does not exist', async () => {
    prismaMock.order.findUnique.mockResolvedValue(null);

    await expect(
      service.findOne('missing-order', Role.ADMIN, 'admin-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
