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
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  let service: OrdersService;
  let txMock: {
    branch: { findUnique: ReturnType<typeof vi.fn> };
    product: { findUnique: ReturnType<typeof vi.fn> };
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    order: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    order: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      branch: { findUnique: vi.fn() },
      product: { findUnique: vi.fn() },
      inventoryBatch: {
        findMany: vi.fn(),
        update: vi.fn(),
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
      order: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
    };
    service = new OrdersService(prismaMock as any);
  });

  it('createOrder should deduct inventory across multiple batches using FEFO order', async () => {
    txMock.branch.findUnique.mockResolvedValue({
      id: 'branch-1',
      name: 'Cobi Bread Tower',
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      isActive: true,
    });
    txMock.inventoryBatch.findMany.mockResolvedValue([
      { id: 'batch-exp-soon', quantity: 2 },
      { id: 'batch-later', quantity: 5 },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.order.create.mockImplementation(async ({ data }) => ({
      id: 'order-1',
      ...data,
    }));

    const order = await service.createOrder(
      {
        branchId: 'branch-1',
        items: [{ productId: 'prod-1', quantity: 4 }],
        paymentMethod: PaymentMethod.COD,
        deliveryType: DeliveryType.EXPRESS_NOW,
        shippingAddress: { address: '69 Hoàng Văn Thái' },
      },
      'user-1',
    );

    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'batch-exp-soon' },
      data: { quantity: { decrement: 2 } },
    });
    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'batch-later' },
      data: { quantity: { decrement: 2 } },
    });
    expect(order.totalAmount).toBe(120000);
  });

  it('createOrder should throw BadRequestException when stock is insufficient', async () => {
    txMock.branch.findUnique.mockResolvedValue({
      id: 'branch-1',
      name: 'Cobi Bread Tower',
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      isActive: true,
    });
    txMock.inventoryBatch.findMany.mockResolvedValue([
      { id: 'batch-1', quantity: 1 },
    ]);

    await expect(
      service.createOrder({
        branchId: 'branch-1',
        items: [{ productId: 'prod-1', quantity: 5 }],
        paymentMethod: PaymentMethod.COD,
        deliveryType: DeliveryType.EXPRESS_NOW,
        shippingAddress: { address: 'Q7' },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('updateStatus should allow CUSTOMER to cancel own PENDING order and restore FEFO batches', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-1',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ batchId: 'batch-1', quantity: 3 }],
    });
    txMock.inventoryBatch.update.mockResolvedValue({});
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

    expect(txMock.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-1' },
      data: { quantity: { increment: 3 } },
    });
    expect(updated.status).toBe(OrderStatus.CANCELLED);
  });

  it('updateStatus should forbid CUSTOMER from cancelling a SHIPPING order', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-1',
      status: OrderStatus.SHIPPING,
      items: [],
    });

    await expect(
      service.updateStatus(
        'order-1',
        { status: OrderStatus.CANCELLED },
        Role.CUSTOMER,
        'cust-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('updateStatus should forbid BRANCH_MANAGER from updating order in another branch', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-hanoi',
      status: OrderStatus.PENDING,
      items: [],
    });

    await expect(
      service.updateStatus(
        'order-1',
        { status: OrderStatus.CONFIRMED },
        Role.BRANCH_MANAGER,
        'mgr-1',
        'branch-q7',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('findOne should throw NotFoundException if order does not exist', async () => {
    prismaMock.order.findUnique.mockResolvedValue(null);

    await expect(
      service.findOne('missing-order', Role.ADMIN, 'admin-1'),
    ).rejects.toThrow(NotFoundException);
  });
});
