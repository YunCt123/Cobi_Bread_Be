import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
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
import { inferOrderSource } from '../products/product-pricing.helper.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { OrdersService } from './orders.service.js';

describe('OrdersService', () => {
  let service: OrdersService;
  let n8nMock: { emit: ReturnType<typeof vi.fn> };
  let realtimeMock: {
    emitOrderCreated: ReturnType<typeof vi.fn>;
    emitOrderUpdated: ReturnType<typeof vi.fn>;
    emitInventoryUpdated: ReturnType<typeof vi.fn>;
  };
  let txMock: {
    user: { findUnique: ReturnType<typeof vi.fn> };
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
      deleteMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
    };
    order: {
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
    nearExpiryDiscountRule: {
      findMany: ReturnType<typeof vi.fn>;
    };
    branchPaymentConfig: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    branch: { findUnique: ReturnType<typeof vi.fn> };
    inventoryBatch: { findMany: ReturnType<typeof vi.fn> };
    order: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    txMock = {
      user: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 'cust-1', role: Role.CUSTOMER, isActive: true }),
      },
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
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      order: {
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: vi.fn(),
      },
      nearExpiryDiscountRule: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      branchPaymentConfig: {
        findUnique: vi.fn().mockResolvedValue({ isEnabled: true }),
      },
    };
    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<any>) =>
        cb(txMock),
      ),
      branch: { findUnique: vi.fn() },
      inventoryBatch: { findMany: vi.fn().mockResolvedValue([]) },
      order: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    realtimeMock = {
      emitOrderCreated: vi.fn(),
      emitOrderUpdated: vi.fn(),
      emitInventoryUpdated: vi.fn(),
    };
    service = new OrdersService(
      prismaMock as any,
      n8nMock as any,
      realtimeMock as any,
    );
  });

  it('CreateOrderDto should only accept COD or BANK_TRANSFER and require branchId & valid customerEmail', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });

    const validCod = await pipe.transform(
      {
        branchId: 'branch-q7',
        items: [{ productId: 'prod-1', quantity: 2 }],
        paymentMethod: 'COD',
        deliveryType: 'EXPRESS_NOW',
        customerEmail: 'buyer@cobibread.vn',
        discountAmount: 10000,
        shippingAddress: { recipientName: 'An', phone: '0909111222', address: 'Q7' },
      },
      { type: 'body', metatype: CreateOrderDto },
    );
    expect(validCod.paymentMethod).toBe(PaymentMethod.COD);
    expect(validCod.discountAmount).toBe(10000);

    const validBank = await pipe.transform(
      {
        branchId: 'branch-q7',
        items: [{ productId: 'prod-1', quantity: 1 }],
        paymentMethod: 'BANK_TRANSFER',
        deliveryType: 'PICKUP',
        customerEmail: 'buyer@cobibread.vn',
        shippingAddress: { recipientName: 'An', phone: '0909111222', address: 'Q7' },
      },
      { type: 'body', metatype: CreateOrderDto },
    );
    expect(validBank.paymentMethod).toBe(PaymentMethod.BANK_TRANSFER);

    await expect(
      pipe.transform(
        {
          branchId: 'branch-q7',
          items: [{ productId: 'prod-1', quantity: 1 }],
          paymentMethod: 'VNPAY',
          deliveryType: 'EXPRESS_NOW',
          customerEmail: 'buyer@cobibread.vn',
          shippingAddress: { address: 'Q7' },
        },
        { type: 'body', metatype: CreateOrderDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        {
          branchId: 'branch-q7',
          items: [{ productId: 'prod-1', quantity: 1 }],
          paymentMethod: 'COD',
          deliveryType: 'EXPRESS_NOW',
          customerEmail: 'not-an-email',
          shippingAddress: { address: 'Q7' },
        },
        { type: 'body', metatype: CreateOrderDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('createOrder (COD) should deduct AVAILABLE batches in FEFO order and emit rich Telegram + Gmail n8n payload immediately', async () => {
    txMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      address: '69 Hoàng Văn Thái, Q7',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      quantity: 20,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValue([
      { id: 'batch-early', quantity: 2, status: BatchStatus.AVAILABLE },
      { id: 'batch-later', quantity: 6, status: BatchStatus.AVAILABLE },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.create.mockImplementation(async ({ data }) => ({
      id: 'order-1',
      createdAt: new Date('2026-12-02T07:00:00.000Z'),
      ...data,
      branch: {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
      },
      items: [
        {
          productId: 'prod-1',
          batchId: 'batch-early',
          quantity: 2,
          unitPrice: 30000,
          product: {
            id: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            storageType: StorageType.FRESH,
          },
        },
        {
          productId: 'prod-1',
          batchId: 'batch-later',
          quantity: 3,
          unitPrice: 30000,
          product: {
            id: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            storageType: StorageType.FRESH,
          },
        },
      ],
    }));

    const order = await service.createOrder(
      {
        branchId: 'branch-q7',
        items: [{ productId: 'prod-1', quantity: 5 }],
        paymentMethod: PaymentMethod.COD,
        deliveryType: DeliveryType.EXPRESS_NOW,
        customerEmail: 'khach@example.com',
        discountAmount: 15000,
        shippingAddress: {
          recipientName: 'Nguyễn Minh',
          phone: '0909888777',
          address: '69 Hoàng Văn Thái',
        },
      },
      'cust-1',
    );

    expect(txMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-q7',
          productId: 'prod-1',
          status: BatchStatus.AVAILABLE,
        }),
        orderBy: { expiresAt: 'asc' },
      }),
    );
    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'batch-early' },
      data: { quantity: { decrement: 2 } },
    });
    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'batch-later' },
      data: { quantity: { decrement: 3 } },
    });
    expect(order.paymentStatus).toBe(PaymentStatus.UNPAID);
    expect(order.shippingFee).toBe(25000);
    expect(order.totalAmount).toBe(160000);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({
        event: 'order-created',
        orderId: 'order-1',
        customerName: 'Nguyễn Minh',
        customerEmail: 'khach@example.com',
        customerPhone: '0909888777',
        paymentMethod: PaymentMethod.COD,
        paymentStatus: PaymentStatus.UNPAID,
        totalItems: 5,
        subtotal: 150000,
        discountAmount: 15000,
        shippingFee: 25000,
        totalAmount: 160000,
        hasFreshItems: true,
        hasFrozenItems: false,
        branch: {
          id: 'branch-q7',
          name: 'Cobi Bread Tower',
          region: 'Hồ Chí Minh',
          address: '69 Hoàng Văn Thái, Q7',
        },
        items: [
          expect.objectContaining({
            productId: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            quantity: 5,
            unitPrice: 30000,
            lineTotal: 150000,
            remainingBranchStock: 3,
          }),
        ],
      }),
    );
    expect(realtimeMock.emitOrderCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'order-1',
        branchId: 'branch-q7',
        userId: 'cust-1',
      }),
    );
    expect(realtimeMock.emitInventoryUpdated).toHaveBeenCalledWith({
      branchId: 'branch-q7',
      productIds: ['prod-1'],
      action: 'order_created',
    });
  });

  it('createOrder (BANK_TRANSFER) should NOT emit order-created webhook while UNPAID', async () => {
    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      address: '69 Hoàng Văn Thái, Q7',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      quantity: 20,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { id: 'batch-1', quantity: 10, status: BatchStatus.AVAILABLE },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.create.mockImplementationOnce(async ({ data }) => ({
      id: 'order-bank-1',
      createdAt: new Date('2026-12-17T10:00:00.000Z'),
      ...data,
      branch: {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
      },
      items: [],
    }));

    const order = await service.createOrder(
      {
        branchId: 'branch-q7',
        items: [{ productId: 'prod-1', quantity: 2 }],
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        deliveryType: DeliveryType.EXPRESS_NOW,
        customerEmail: 'khach@example.com',
        shippingAddress: { recipientName: 'An', phone: '0909888777', address: 'Q7' },
      },
      'cust-1',
    );

    expect(order.paymentMethod).toBe(PaymentMethod.BANK_TRANSFER);
    expect(order.paymentStatus).toBe(PaymentStatus.UNPAID);
    expect(n8nMock.emit).not.toHaveBeenCalled();
    expect(realtimeMock.emitOrderCreated).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      label: 'EXPRESS_NOW adds 25,000 shippingFee',
      deliveryType: DeliveryType.EXPRESS_NOW,
      unitPrice: 79000,
      quantity: 1,
      discountAmount: 0,
      expectedSubtotal: 79000,
      expectedDiscount: 0,
      expectedShippingFee: 25000,
      expectedTotal: 104000,
    },
    {
      label: 'SCHEDULED adds 25,000 shippingFee',
      deliveryType: DeliveryType.SCHEDULED,
      unitPrice: 40000,
      quantity: 2,
      discountAmount: 10000,
      expectedSubtotal: 80000,
      expectedDiscount: 10000,
      expectedShippingFee: 25000,
      expectedTotal: 95000,
    },
    {
      label: 'PICKUP has 0 shippingFee',
      deliveryType: DeliveryType.PICKUP,
      unitPrice: 40000,
      quantity: 2,
      discountAmount: 10000,
      expectedSubtotal: 80000,
      expectedDiscount: 10000,
      expectedShippingFee: 0,
      expectedTotal: 70000,
    },
    {
      label: 'discount > subtotal on EXPRESS_NOW clamps goods to 0 and keeps totalAmount = shippingFee (25,000)',
      deliveryType: DeliveryType.EXPRESS_NOW,
      unitPrice: 30000,
      quantity: 1,
      discountAmount: 50000,
      expectedSubtotal: 30000,
      expectedDiscount: 30000,
      expectedShippingFee: 25000,
      expectedTotal: 25000,
    },
    {
      label: 'discount > subtotal on PICKUP keeps totalAmount = 0 (non-negative)',
      deliveryType: DeliveryType.PICKUP,
      unitPrice: 30000,
      quantity: 1,
      discountAmount: 50000,
      expectedSubtotal: 30000,
      expectedDiscount: 30000,
      expectedShippingFee: 0,
      expectedTotal: 0,
    },
  ])(
    'createOrder shipping fee calculation: $label',
    async ({
      deliveryType,
      unitPrice,
      quantity,
      discountAmount,
      expectedSubtotal,
      expectedDiscount,
      expectedShippingFee,
      expectedTotal,
    }) => {
      txMock.branch.findUnique.mockResolvedValue({
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
        isActive: true,
      });
      txMock.product.findUnique.mockResolvedValue({
        id: 'prod-1',
        name: 'Bánh Mì Kem Tươi',
        price: unitPrice,
        quantity: 20,
        isActive: true,
        storageType: StorageType.FRESH,
      });
      txMock.inventoryBatch.findMany.mockResolvedValue([
        { id: 'batch-1', quantity: 10, status: BatchStatus.AVAILABLE },
      ]);
      txMock.inventoryBatch.update.mockResolvedValue({});
      txMock.product.update.mockResolvedValue({});
      txMock.order.create.mockImplementation(async ({ data }) => ({
        id: 'order-calc',
        createdAt: new Date('2026-12-16T10:00:00.000Z'),
        ...data,
        branch: {
          id: 'branch-q7',
          name: 'Cobi Bread Tower',
          region: 'Hồ Chí Minh',
          address: '69 Hoàng Văn Thái, Q7',
        },
        items: [],
      }));

      const order = await service.createOrder(
        {
          branchId: 'branch-q7',
          items: [{ productId: 'prod-1', quantity }],
          paymentMethod: PaymentMethod.COD,
          deliveryType,
          customerEmail: 'khach@example.com',
          discountAmount,
          shippingAddress: { recipientName: 'Minh', phone: '0909888777', address: 'Q7' },
        },
        'cust-1',
      );

      expect(order.shippingFee).toBe(expectedShippingFee);
      expect(order.discountAmount).toBe(expectedDiscount);
      expect(order.totalAmount).toBe(expectedTotal);
      expect(n8nMock.emit).toHaveBeenCalledWith(
        'order-created',
        expect.objectContaining({
          subtotal: expectedSubtotal,
          discountAmount: expectedDiscount,
          shippingFee: expectedShippingFee,
          totalAmount: expectedTotal,
        }),
      );
    },
  );

  it('createOrder should reject with 400 BadRequestException when quantity exceeds AVAILABLE stock at chosen branch', async () => {
    txMock.branch.findUnique.mockResolvedValue({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValue({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      quantity: 50,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    // Chỉ còn 2 bánh AVAILABLE tại chi nhánh (các lô IN_TRANSIT không được tính)
    txMock.inventoryBatch.findMany.mockResolvedValue([
      { id: 'batch-1', quantity: 2, status: BatchStatus.AVAILABLE },
    ]);

    await expect(
      service.createOrder(
        {
          branchId: 'branch-q7',
          items: [{ productId: 'prod-1', quantity: 5 }],
          paymentMethod: PaymentMethod.COD,
          deliveryType: DeliveryType.EXPRESS_NOW,
          customerEmail: 'khach@example.com',
          shippingAddress: { address: '69 Hoàng Văn Thái' },
        },
        'cust-1',
      ),
    ).rejects.toThrow(BadRequestException);

    expect(txMock.inventoryBatch.update).not.toHaveBeenCalled();
    expect(txMock.order.create).not.toHaveBeenCalled();
  });

  it('findAll for BRANCH_MANAGER should strictly filter own branchId and attach currentBranchRemainingQty', async () => {
    prismaMock.order.findMany.mockResolvedValue([
      {
        id: 'order-1',
        branchId: 'branch-q7',
        items: [{ id: 'oi-1', productId: 'prod-1', quantity: 2 }],
      },
    ]);
    prismaMock.inventoryBatch.findMany.mockResolvedValue([
      { branchId: 'branch-q7', productId: 'prod-1', quantity: 14 },
    ]);

    const orders = (await service.findAll(
      { branchId: 'branch-hanoi', unassignedOnly: true },
      Role.BRANCH_MANAGER,
      'branch-q7',
    )) as any[];

    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { branchId: 'branch-q7', archivedAt: null },
      }),
    );
    expect((orders[0].items[0] as any).currentBranchRemainingQty).toBe(14);
  });

  it('findOne should forbid BRANCH_MANAGER from viewing another branch or unassigned order (403)', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-other',
      branchId: 'branch-hanoi',
      userId: 'cust-1',
      items: [],
    });

    await expect(
      service.findOne('order-other', Role.BRANCH_MANAGER, 'mgr-1', 'branch-q7'),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-null',
      branchId: null,
      userId: 'cust-1',
      items: [],
    });

    await expect(
      service.findOne('order-null', Role.BRANCH_MANAGER, 'mgr-1', 'branch-q7'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('updateStatus should forbid BRANCH_MANAGER on other branch and avoid double-deducting already-batched order on CONFIRMED', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-other',
      userId: 'cust-1',
      branchId: 'branch-hanoi',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 3 }],
    });

    await expect(
      service.updateStatus(
        'order-other',
        { status: OrderStatus.CONFIRMED },
        Role.BRANCH_MANAGER,
        'mgr-q7',
        'branch-q7',
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 3 }],
    });
    txMock.order.update.mockResolvedValueOnce({
      id: 'order-1',
      branchId: 'branch-q7',
      status: OrderStatus.CONFIRMED,
      discountAmount: 10000,
      shippingFee: 25000,
      totalAmount: 105000,
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          batchId: 'batch-1',
          quantity: 3,
          unitPrice: 30000,
        },
      ],
    });
    prismaMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { branchId: 'branch-q7', productId: 'prod-1', quantity: 7 },
    ]);

    const confirmed = await service.updateStatus(
      'order-1',
      { status: OrderStatus.CONFIRMED },
      Role.BRANCH_MANAGER,
      'mgr-q7',
      'branch-q7',
    );

    expect(txMock.inventoryBatch.update).not.toHaveBeenCalled();
    expect(confirmed.status).toBe(OrderStatus.CONFIRMED);
    expect((confirmed.items[0] as any).currentBranchRemainingQty).toBe(7);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-status',
      expect.objectContaining({
        event: 'order-status',
        orderId: 'order-1',
        previousStatus: OrderStatus.PENDING,
        status: OrderStatus.CONFIRMED,
        subtotal: 90000,
        discountAmount: 10000,
        shippingFee: 25000,
        totalAmount: 105000,
      }),
    );
  });

  it('updateStatus -> CANCELLED should restore FEFO batch stock for orders deducted at creation', async () => {
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 3 }],
    });
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValue({
      id: 'order-1',
      branchId: 'branch-q7',
      status: OrderStatus.CANCELLED,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 3 }],
    });

    await service.updateStatus(
      'order-1',
      { status: OrderStatus.CANCELLED },
      Role.CUSTOMER,
      'cust-1',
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

  it('getPackingSlip (BE-6) should return complete standardized packing slip data and enforce branch scope', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-slip-1',
      orderCode: 'CB-20261210-1234',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.CONFIRMED,
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: PaymentStatus.PAID,
      paidAt: new Date('2026-12-10T07:05:00.000Z'),
      paymentReference: 'VNP123',
      deliveryType: DeliveryType.EXPRESS_NOW,
      customerEmail: 'khach@cobibread.vn',
      discountAmount: 10000,
      shippingFee: 25000,
      totalAmount: 75000,
      shippingAddress: {
        recipientName: 'Trần An',
        phone: '0909000111',
        address: '69 Hoàng Văn Thái',
      },
      note: 'Bỏ thêm tương ớt',
      createdAt: new Date('2026-12-10T07:00:00.000Z'),
      branch: {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        nameEn: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
        phone: '028 5411 7799',
      },
      user: {
        id: 'cust-1',
        email: 'khach@cobibread.vn',
        fullName: 'Trần An',
        phone: '0909000111',
      },
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          batchId: 'batch-1',
          quantity: 2,
          unitPrice: 30000,
          product: {
            id: 'prod-1',
            sku: 'CB-BMKT-75',
            name: 'Bánh Mì Kem Tươi',
            nameEn: 'Fresh Cream Bread',
            storageType: StorageType.FRESH,
            netWeightG: 75,
          },
          batch: {
            id: 'batch-1',
            batchCode: 'BATCH-20261210',
            manufacturedAt: new Date('2026-12-10T00:00:00.000Z'),
            expiresAt: new Date('2026-12-13T00:00:00.000Z'),
          },
        },
      ],
    });
    prismaMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { branchId: 'branch-q7', productId: 'prod-1', quantity: 18 },
    ]);

    const slip = await service.getPackingSlip(
      'order-slip-1',
      Role.BRANCH_MANAGER,
      'mgr-q7',
      'branch-q7',
    );

    expect(slip.orderCode).toBe('CB-20261210-1234');
    expect(slip.customer).toEqual({
      name: 'Trần An',
      phone: '0909000111',
      email: 'khach@cobibread.vn',
    });
    expect(slip.branch?.phone).toBe('028 5411 7799');
    expect(slip.totalItems).toBe(2);
    expect(slip.subtotal).toBe(60000);
    expect(slip.discountAmount).toBe(10000);
    expect(slip.shippingFee).toBe(25000);
    expect(slip.totalAmount).toBe(75000);
    expect(slip.items[0]).toEqual(
      expect.objectContaining({
        sku: 'CB-BMKT-75',
        storageType: StorageType.FRESH,
        netWeightG: 75,
        lineTotal: 60000,
        batchCode: 'BATCH-20261210',
        currentBranchRemainingQty: 18,
      }),
    );
  });

  it('STAFF of branch A should be blocked from viewing branch B orders and from updateStatus; B2B should have CUSTOMER-level ownership checks', async () => {
    await expect(
      service.findAll({ branchId: 'branch-b' }, Role.STAFF, 'branch-a'),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-b',
      branchId: 'branch-b',
      userId: 'cust-1',
      items: [],
    });
    await expect(
      service.findOne('order-b', Role.STAFF, 'staff-a', 'branch-a'),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-a',
      branchId: 'branch-b',
      userId: 'cust-1',
      status: OrderStatus.PENDING,
      items: [],
    });
    await expect(
      service.updateStatus(
        'order-a',
        { status: OrderStatus.CONFIRMED },
        Role.STAFF,
        'staff-a',
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    // B2B trying to view another user's order -> 403
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-other-user',
      branchId: 'branch-a',
      userId: 'cust-2',
      items: [],
    });
    await expect(
      service.findOne('order-other-user', Role.B2B, 'b2b-1', null),
    ).rejects.toThrow(ForbiddenException);

    // B2B trying to confirm own order -> 403 (only CANCELLED allowed like CUSTOMER)
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-b2b',
      branchId: 'branch-a',
      userId: 'b2b-1',
      status: OrderStatus.PENDING,
      items: [],
    });
    await expect(
      service.updateStatus(
        'order-b2b',
        { status: OrderStatus.CONFIRMED },
        Role.B2B,
        'b2b-1',
        null,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('createPosOrder (Phase 2) should deduct FEFO batches, set DELIVERED/PAID/staffId, and block cross-branch POS', async () => {
    await expect(
      service.createPosOrder(
        {
          branchId: 'branch-b',
          items: [{ productId: 'prod-1', quantity: 1 }],
        },
        'staff-a',
        'branch-a',
      ),
    ).rejects.toThrow(ForbiddenException);

    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      name: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      address: '69 Hoàng Văn Thái, Q7',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      quantity: 20,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { id: 'batch-1', quantity: 2, status: BatchStatus.AVAILABLE },
      { id: 'batch-2', quantity: 5, status: BatchStatus.AVAILABLE },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.create.mockImplementationOnce(async ({ data }) => ({
      id: 'pos-order-1',
      createdAt: new Date('2026-12-16T08:00:00.000Z'),
      ...data,
      items: data.items.create,
      branch: { id: 'branch-a', name: 'Cobi Bread Tower' },
      staff: { id: 'staff-a', fullName: 'Nhân viên A', email: 'staff@cobibread.com' },
    }));

    const posOrder = await service.createPosOrder(
      {
        items: [{ productId: 'prod-1', quantity: 4 }],
        paymentMethod: PaymentMethod.CASH,
        discountAmount: 10000,
        customerName: 'Khách tại quầy',
      },
      'staff-a',
      'branch-a',
    );

    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(1, {
      where: { id: 'batch-1' },
      data: { quantity: { decrement: 2 } },
    });
    expect(txMock.inventoryBatch.update).toHaveBeenNthCalledWith(2, {
      where: { id: 'batch-2' },
      data: { quantity: { decrement: 2 } },
    });
    expect(posOrder.staffId).toBe('staff-a');
    expect(posOrder.branchId).toBe('branch-a');
    expect(posOrder.status).toBe(OrderStatus.DELIVERED);
    expect(posOrder.paymentStatus).toBe(PaymentStatus.PAID);
    expect(posOrder.paymentMethod).toBe(PaymentMethod.CASH);
    expect(posOrder.shippingFee).toBe(0);
    expect(posOrder.totalAmount).toBe(110000);
    expect(realtimeMock.emitInventoryUpdated).toHaveBeenCalledWith({
      branchId: 'branch-a',
      productIds: ['prod-1'],
      action: 'pos_order_created',
    });
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({
        event: 'order-created',
        paymentMethod: PaymentMethod.CASH,
        paymentStatus: PaymentStatus.PAID,
        shippingFee: 0,
        totalAmount: 110000,
      }),
    );
  });

  it('updateStatus (Mục 1): manual PAID confirm on BANK_TRANSFER emits order-created once, repeat does not duplicate, and cancelling UNPAID BANK_TRANSFER emits nothing', async () => {
    const unpaidBankOrder = {
      id: 'order-bank-2',
      orderCode: 'CB-20261217-1001',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: PaymentStatus.UNPAID,
      deliveryType: DeliveryType.EXPRESS_NOW,
      customerEmail: 'khach@cobibread.vn',
      discountAmount: 0,
      shippingFee: 25000,
      totalAmount: 85000,
      paidAt: null,
      shippingAddress: {
        recipientName: 'Trần An',
        phone: '0909111222',
        address: 'Q7',
      },
      createdAt: new Date('2026-12-17T08:00:00.000Z'),
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          batchId: 'batch-1',
          quantity: 2,
          unitPrice: 30000,
        },
      ],
    };

    const paidBankOrderResponse = {
      ...unpaidBankOrder,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
      paidAt: new Date('2026-12-17T08:05:00.000Z'),
      branch: {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái',
      },
      user: {
        id: 'cust-1',
        fullName: 'Trần An',
        email: 'khach@cobibread.vn',
        phone: '0909111222',
      },
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          batchId: 'batch-1',
          quantity: 2,
          unitPrice: 30000,
          product: {
            id: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            storageType: StorageType.FRESH,
          },
        },
      ],
    };

    // 1. Admin confirms PAID (UNPAID -> PAID) -> emits order-created once with paymentStatus: PAID
    prismaMock.order.findUnique.mockResolvedValueOnce(unpaidBankOrder);
    txMock.order.updateMany.mockResolvedValueOnce({ count: 1 });
    txMock.order.update.mockResolvedValueOnce(paidBankOrderResponse);
    prismaMock.inventoryBatch.findMany.mockResolvedValue([
      { branchId: 'branch-q7', productId: 'prod-1', quantity: 12 },
    ]);

    await service.updateStatus(
      'order-bank-2',
      { status: OrderStatus.PAID },
      Role.ADMIN,
      'admin-1',
    );

    const createdCalls1 = n8nMock.emit.mock.calls.filter(
      (c) => c[0] === 'order-created',
    );
    expect(createdCalls1).toHaveLength(1);
    expect(createdCalls1[0][1]).toEqual(
      expect.objectContaining({
        event: 'order-created',
        orderCode: 'CB-20261217-1001',
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.PAID,
        subtotal: 60000,
        shippingFee: 25000,
        totalAmount: 85000,
      }),
    );

    // 2. Admin clicks PAID again (already PAID) -> NO duplicate order-created
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...unpaidBankOrder,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
    });
    txMock.order.update.mockResolvedValueOnce(paidBankOrderResponse);

    await service.updateStatus(
      'order-bank-2',
      { status: OrderStatus.PAID },
      Role.ADMIN,
      'admin-1',
    );

    const createdCalls2 = n8nMock.emit.mock.calls.filter(
      (c) => c[0] === 'order-created',
    );
    expect(createdCalls2).toHaveLength(1);

    // 3. Cancelling an UNPAID BANK_TRANSFER order -> emits NO n8n notification at all
    n8nMock.emit.mockClear();
    prismaMock.order.findUnique.mockResolvedValueOnce(unpaidBankOrder);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValueOnce({
      ...unpaidBankOrder,
      status: OrderStatus.CANCELLED,
      paymentStatus: PaymentStatus.UNPAID,
    });

    await service.updateStatus(
      'order-bank-2',
      { status: OrderStatus.CANCELLED },
      Role.CUSTOMER,
      'cust-1',
    );
    expect(n8nMock.emit).not.toHaveBeenCalled();
  });

  it('Mục 2 (multi-staff POS): STAFF sees all branch orders including online and other staff POS, and manager can filter by staffId with staffName', async () => {
    // 1. STAFF findAll strictly scopes to own staffId + branchId and returns staffName
    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-a1',
        branchId: 'branch-a',
        staffId: 'staff-a1',
        staff: { id: 'staff-a1', fullName: 'Nguyễn An', email: 'an@cobi.vn' },
        items: [{ id: 'oi-1', productId: 'prod-1', quantity: 1, unitPrice: 30000 }],
      },
    ]);
    const staffOrders = (await service.findAll(
      {},
      Role.STAFF,
      'branch-a',
      'staff-a1',
    )) as any[];
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
        }),
      }),
    );
    expect(staffOrders[0].staffName).toBe('Nguyễn An');

    // Khớp chính sách a8496c0 (Mục C chốt #5): STAFF được xem/lọc mọi đơn thuộc chi nhánh mình kể cả POS đồng nghiệp
    prismaMock.order.findMany.mockResolvedValueOnce([]);
    await service.findAll(
      { staffId: 'staff-a2' },
      Role.STAFF,
      'branch-a',
      'staff-a1',
    );
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: 'staff-a2',
          archivedAt: null,
        }),
      }),
    );

    // 2. BRANCH_MANAGER can filter by staffId and sees staffName
    prismaMock.order.findMany.mockResolvedValueOnce([
      {
        id: 'pos-a2',
        branchId: 'branch-a',
        staffId: 'staff-a2',
        staff: { id: 'staff-a2', fullName: 'Trần Bình', email: 'binh@cobi.vn' },
        items: [],
      },
    ]);
    const mgrOrders = (await service.findAll(
      { staffId: 'staff-a2' },
      Role.BRANCH_MANAGER,
      'branch-a',
      'mgr-a',
    )) as any[];
    expect(prismaMock.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          staffId: 'staff-a2',
        }),
      }),
    );
    expect(mgrOrders[0].staffName).toBe('Trần Bình');

    // 5. STAFF cancelling own POS order -> allowed & restores batch stock
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'pos-a1',
      branchId: 'branch-a',
      staffId: 'staff-a1',
      status: OrderStatus.DELIVERED,
      paymentMethod: PaymentMethod.CASH,
      paymentStatus: PaymentStatus.PAID,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 2, unitPrice: 30000 }],
    });
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.update.mockResolvedValueOnce({
      id: 'pos-a1',
      branchId: 'branch-a',
      staffId: 'staff-a1',
      staff: { id: 'staff-a1', fullName: 'Nguyễn An', email: 'an@cobi.vn' },
      status: OrderStatus.CANCELLED,
      paymentMethod: PaymentMethod.CASH,
      paymentStatus: PaymentStatus.REFUNDED,
      totalAmount: 60000,
      items: [{ id: 'oi-1', productId: 'prod-1', batchId: 'batch-1', quantity: 2, unitPrice: 30000 }],
    });

    const cancelledOwn: any = await service.updateStatus(
      'pos-a1',
      { status: OrderStatus.CANCELLED },
      Role.STAFF,
      'staff-a1',
      'branch-a',
    );
    expect(cancelledOwn.status).toBe(OrderStatus.CANCELLED);
    expect(cancelledOwn.staffName).toBe('Nguyễn An');
    expect(txMock.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-1' },
      data: { quantity: { increment: 2 } },
    });
  });

  it('Mục 6: B2B checkout applies BE wholesalePrice snapshot (ignores client price tampering), tags source=B2B, and inferOrderSource backfills legacy orders accurately', async () => {
    // 1. ValidationPipe strips tampered unitPrice/wholesalePrice/source injected from client
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const sanitized = (await pipe.transform(
      {
        branchId: 'branch-q7',
        items: [
          {
            productId: 'prod-1',
            quantity: 10,
            unitPrice: 1,
            price: 1,
            wholesalePrice: 1,
          },
        ],
        paymentMethod: 'COD',
        deliveryType: 'EXPRESS_NOW',
        customerEmail: 'b2b@partner.vn',
        source: 'RETAIL',
        shippingAddress: {
          recipientName: 'Partner Cafe',
          phone: '0909333444',
          address: 'Q7',
        },
      },
      { type: 'body', metatype: CreateOrderDto },
    )) as any;

    expect(sanitized.source).toBeUndefined();
    expect(sanitized.items[0].unitPrice).toBeUndefined();
    expect(sanitized.items[0].price).toBeUndefined();

    // 2. B2B user places order -> BE looks up role B2B in DB, snapshots wholesalePrice (22,000 instead of retail 30,000), sets source = B2B
    txMock.user.findUnique.mockResolvedValueOnce({
      id: 'b2b-user-1',
      role: Role.B2B,
      isActive: true,
    });
    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-q7',
      name: 'Cobi Bread Tower',
      region: 'Hồ Chí Minh',
      address: '69 Hoàng Văn Thái, Q7',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Mì Kem Tươi',
      price: 30000,
      wholesalePrice: 22000,
      quantity: 50,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { id: 'batch-1', quantity: 20, status: BatchStatus.AVAILABLE },
    ]);
    txMock.inventoryBatch.update.mockResolvedValue({});
    txMock.product.update.mockResolvedValue({});
    txMock.order.create.mockImplementationOnce(async ({ data }) => ({
      id: 'order-b2b-1',
      createdAt: new Date('2026-12-19T05:00:00.000Z'),
      ...data,
      branch: {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái, Q7',
      },
      items: data.items.create,
    }));

    const b2bOrder = await service.createOrder(sanitized, 'b2b-user-1');

    expect(b2bOrder.source).toBe(OrderSource.B2B);
    expect(b2bOrder.items[0].unitPrice).toBe(22000);
    // 10 * 22,000 = 220,000 + 25,000 EXPRESS_NOW shipping = 245,000
    expect(b2bOrder.totalAmount).toBe(245000);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({
        source: OrderSource.B2B,
        subtotal: 220000,
        shippingFee: 25000,
        totalAmount: 245000,
      }),
    );

    // 3. Backfill inference for legacy orders without explicit source
    expect(inferOrderSource({ staffId: 'staff-1', userRole: null })).toBe(
      OrderSource.POS,
    );
    expect(inferOrderSource({ staffId: null, userRole: Role.B2B })).toBe(
      OrderSource.B2B,
    );
    expect(inferOrderSource({ staffId: null, userRole: Role.CUSTOMER })).toBe(
      OrderSource.RETAIL,
    );
    expect(inferOrderSource({ staffId: null, userRole: null })).toBe(
      OrderSource.RETAIL,
    );
  });

  it('Mục C1: restoreOrder đủ kho khôi phục đúng trạng thái, trừ FEFO, reset REFUNDED/VietQR hết hạn về UNPAID + cấp paymentExpiresAt mới; restore lần 2 báo 400', async () => {
    const expiredAt = new Date(Date.now() - 60_000);
    const futureExpiry = new Date(Date.now() + 48 * 3_600_000);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-cancelled-1',
      orderCode: 'CB-20261224-1111',
      branchId: 'branch-a',
      userId: 'cust-1',
      source: OrderSource.RETAIL,
      status: OrderStatus.CANCELLED,
      previousStatus: OrderStatus.CONFIRMED,
      archivedAt: new Date(),
      paymentMethod: PaymentMethod.VIETQR,
      paymentStatus: PaymentStatus.REFUNDED,
      paymentExpiresAt: expiredAt,
      items: [
        {
          id: 'oi-old',
          productId: 'prod-1',
          batchId: 'batch-old',
          quantity: 2,
          unitPrice: 24000,
          originalUnitPrice: 30000,
          discountPercent: 20,
          discountReason: 'NEAR_EXPIRY',
          product: { id: 'prod-1', name: 'Bánh Tươi', storageType: StorageType.FRESH },
        },
      ],
    });
    txMock.order.updateMany.mockResolvedValueOnce({ count: 1 });
    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      name: 'CN A',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Tươi',
      quantity: 10,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { id: 'batch-new', quantity: 5, status: BatchStatus.AVAILABLE, expiresAt: futureExpiry },
    ]);
    txMock.inventoryBatch.update.mockResolvedValueOnce({});
    txMock.product.update.mockResolvedValueOnce({});
    txMock.order.findUniqueOrThrow.mockResolvedValueOnce({
      id: 'ord-cancelled-1',
      orderCode: 'CB-20261224-1111',
      branchId: 'branch-a',
      userId: 'cust-1',
      status: OrderStatus.CONFIRMED,
      archivedAt: null,
      paymentMethod: PaymentMethod.VIETQR,
      paymentStatus: PaymentStatus.UNPAID,
      paymentExpiresAt: new Date(Date.now() + 2 * 3_600_000),
      items: [{ id: 'oi-new', productId: 'prod-1', batchId: 'batch-new', quantity: 2, unitPrice: 24000 }],
    });

    const restored: any = await service.restoreOrder(
      'ord-cancelled-1',
      Role.STAFF,
      'branch-a',
    );

    expect(restored.status).toBe(OrderStatus.CONFIRMED);
    expect(restored.paymentStatus).toBe(PaymentStatus.UNPAID);
    expect(restored.archivedAt).toBeNull();
    expect(txMock.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ord-cancelled-1', status: OrderStatus.CANCELLED },
        data: expect.objectContaining({
          status: OrderStatus.CONFIRMED,
          archivedAt: null,
          paymentStatus: PaymentStatus.UNPAID,
          paymentExpiresAt: expect.any(Date),
        }),
      }),
    );
    expect(txMock.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'batch-new' },
      data: { quantity: { decrement: 2 } },
    });

    // Restore lần 2 khi đơn không còn CANCELLED -> 400
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-cancelled-1',
      branchId: 'branch-a',
      status: OrderStatus.CONFIRMED,
      items: [],
    });
    await expect(
      service.restoreOrder('ord-cancelled-1', Role.STAFF, 'branch-a'),
    ).rejects.toThrow(BadRequestException);
  });

  it('Mục C2: restoreOrder thiếu kho trả 409 Conflict, không trừ kho và không khôi phục một phần', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-low-stock',
      branchId: 'branch-a',
      status: OrderStatus.CANCELLED,
      previousStatus: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      paymentStatus: PaymentStatus.UNPAID,
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          quantity: 10,
          unitPrice: 30000,
          product: { id: 'prod-1', name: 'Bánh Kem', storageType: StorageType.FRESH },
        },
      ],
    });
    txMock.order.updateMany.mockResolvedValueOnce({ count: 1 });
    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      name: 'CN A',
      isActive: true,
    });
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Kem',
      quantity: 3,
      isActive: true,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      {
        id: 'batch-1',
        quantity: 3,
        status: BatchStatus.AVAILABLE,
        expiresAt: new Date(Date.now() + 24 * 3_600_000),
      },
    ]);

    await expect(
      service.restoreOrder('ord-low-stock', Role.BRANCH_MANAGER, 'branch-a'),
    ).rejects.toThrow(/Không đủ tồn kho.*Bánh Kem/);
    expect(txMock.inventoryBatch.update).not.toHaveBeenCalled();
    expect(txMock.orderItem.createMany).not.toHaveBeenCalled();
  });

  it('Mục C3: recreateOrder tạo đơn mới PENDING với mã mới, tính lại giá hiện tại (gồm giảm cận date), giữ nguyên đơn gốc CANCELLED, và POS giữ source POS + CASH không bắt email', async () => {
    const in10h = new Date(Date.now() + 10 * 3_600_000);
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-pos-cancelled',
      orderCode: 'POS-20261220-1234',
      branchId: 'branch-a',
      userId: null,
      staffId: 'staff-1',
      source: OrderSource.POS,
      status: OrderStatus.CANCELLED,
      paymentMethod: PaymentMethod.CASH,
      paymentStatus: PaymentStatus.REFUNDED,
      deliveryType: DeliveryType.PICKUP,
      customerEmail: null,
      shippingAddress: { type: 'POS', recipientName: 'Khách quầy' },
      note: 'Ít đường',
      items: [
        {
          id: 'oi-old',
          productId: 'prod-1',
          quantity: 2,
          unitPrice: 30000, // giá cũ trước khi cận date
        },
      ],
    });
    txMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      name: 'CN A',
      isActive: true,
      nearExpiryDiscountEnabled: true,
      nearExpiryApplyB2b: false,
    });
    txMock.nearExpiryDiscountRule.findMany.mockResolvedValueOnce([
      { hoursBeforeExpiry: 24, discountPercent: 40, isActive: true },
    ]);
    txMock.product.findUnique.mockResolvedValueOnce({
      id: 'prod-1',
      name: 'Bánh Mì Kem',
      price: 30000,
      wholesalePrice: 22000,
      quantity: 20,
      isActive: true,
      storageType: StorageType.FRESH,
    });
    txMock.inventoryBatch.findMany.mockResolvedValueOnce([
      {
        id: 'batch-near',
        quantity: 10,
        status: BatchStatus.AVAILABLE,
        expiresAt: in10h,
      },
    ]);
    txMock.inventoryBatch.update.mockResolvedValueOnce({});
    txMock.product.update.mockResolvedValueOnce({});
    txMock.order.create.mockImplementationOnce(async ({ data }: any) => ({
      id: 'ord-pos-new',
      createdAt: new Date(),
      ...data,
      items: data.items.create,
    }));

    const recreated: any = await service.recreateOrder(
      'ord-pos-cancelled',
      Role.STAFF,
      'staff-2',
      'branch-a',
    );

    expect(recreated.id).toBe('ord-pos-new');
    expect(recreated.orderCode).not.toBe('POS-20261220-1234');
    expect(recreated.orderCode.startsWith('POS-')).toBe(true);
    expect(recreated.status).toBe(OrderStatus.PENDING);
    expect(recreated.source).toBe(OrderSource.POS);
    expect(recreated.paymentMethod).toBe(PaymentMethod.CASH);
    expect(recreated.customerEmail).toBeNull();
    expect(recreated.recreatedFromOrderId).toBe('ord-pos-cancelled');
    // Giá hiện tại áp giảm cận date 40%: 30,000 * 0.6 = 18,000 * 2 = 36,000
    expect(recreated.items[0].unitPrice).toBe(18000);
    expect(recreated.items[0].discountPercent).toBe(40);
    expect(recreated.totalAmount).toBe(36000);
    // Đơn gốc không bị update
    expect(txMock.order.update).not.toHaveBeenCalled();
  });

  it('Mục C4 & C5: archiveOrder ẩn khỏi danh sách mặc định, includeArchived=true hiện lại; chéo chi nhánh -> 404, CUSTOMER/B2B -> 403, đơn chưa hủy -> 400', async () => {
    // Archive thành công
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-c-1',
      orderCode: 'CB-1',
      branchId: 'branch-a',
      status: OrderStatus.CANCELLED,
      archivedAt: null,
      items: [],
    });
    const archivedTime = new Date('2026-12-24T01:00:00.000Z');
    prismaMock.order.update.mockResolvedValueOnce({
      id: 'ord-c-1',
      orderCode: 'CB-1',
      branchId: 'branch-a',
      status: OrderStatus.CANCELLED,
      archivedAt: archivedTime,
      items: [],
    });

    const archived: any = await service.archiveOrder(
      'ord-c-1',
      Role.ADMIN,
      null,
    );
    expect(archived.archivedAt).toEqual(archivedTime);

    // findAll mặc định lọc archivedAt: null
    prismaMock.order.findMany.mockResolvedValueOnce([]);
    await service.findAll({}, Role.ADMIN, null, 'admin-1');
    expect(prismaMock.order.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ archivedAt: null }),
      }),
    );

    // findAll includeArchived=true không gán archivedAt: null
    prismaMock.order.findMany.mockResolvedValueOnce([]);
    await service.findAll(
      { includeArchived: true },
      Role.BRANCH_MANAGER,
      'branch-a',
      'mgr-a',
    );
    const lastWhere = prismaMock.order.findMany.mock.calls.at(-1)?.[0]?.where;
    expect(lastWhere.archivedAt).toBeUndefined();
    expect(lastWhere.branchId).toBe('branch-a');

    // Chéo chi nhánh -> 404 thống nhất
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-branch-b',
      branchId: 'branch-b',
      status: OrderStatus.CANCELLED,
      items: [],
    });
    await expect(
      service.archiveOrder('ord-branch-b', Role.BRANCH_MANAGER, 'branch-a'),
    ).rejects.toThrow(NotFoundException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-branch-b',
      branchId: 'branch-b',
      status: OrderStatus.CANCELLED,
      items: [],
    });
    await expect(
      service.restoreOrder('ord-branch-b', Role.STAFF, 'branch-a'),
    ).rejects.toThrow(NotFoundException);

    // CUSTOMER / B2B -> 403
    await expect(
      service.restoreOrder('ord-c-1', Role.CUSTOMER, null),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.recreateOrder('ord-c-1', Role.B2B, 'b2b-1', null),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.archiveOrder('ord-c-1', Role.CUSTOMER, null),
    ).rejects.toThrow(ForbiddenException);

    // Đơn chưa hủy (PENDING) -> 400
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'ord-pending',
      branchId: 'branch-a',
      status: OrderStatus.PENDING,
      items: [],
    });
    await expect(
      service.archiveOrder('ord-pending', Role.ADMIN, null),
    ).rejects.toThrow(BadRequestException);
  });

  it('serialize BigInt payosOrderCode sang number trên findAll/findOne/getMyOrders/assignBranch không gây lỗi JSON.stringify', async () => {
    const bigPayosCode = BigInt('1735000001234');
    const payosOrderRow = {
      id: 'ord-payos-bigint',
      orderCode: 'CB-20261224-9999',
      branchId: 'branch-a',
      userId: 'cust-1',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.PAYOS,
      paymentStatus: PaymentStatus.UNPAID,
      payosOrderCode: bigPayosCode,
      totalAmount: 120000,
      items: [
        {
          id: 'oi-1',
          productId: 'prod-1',
          quantity: 4,
          unitPrice: 30000,
        },
      ],
    };

    // 1. findAll (paginated)
    (prismaMock.order as any).count = vi.fn().mockResolvedValueOnce(1);
    prismaMock.order.findMany.mockResolvedValueOnce([payosOrderRow]);
    (prismaMock.order as any).groupBy = vi
      .fn()
      .mockResolvedValueOnce([{ status: OrderStatus.PENDING, _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ source: OrderSource.RETAIL, _count: { _all: 1 } }]);
    prismaMock.order.findMany.mockResolvedValueOnce([]);

    const listRes: any = await service.findAll(
      { page: 1, limit: 10 },
      Role.ADMIN,
      null,
      'admin-1',
    );
    expect(listRes.data[0].payosOrderCode).toBe(1735000001234);
    expect(typeof listRes.data[0].payosOrderCode).toBe('number');
    expect(() => JSON.stringify(listRes)).not.toThrow();

    // 2. findOne
    prismaMock.order.findUnique.mockResolvedValueOnce(payosOrderRow);
    const oneRes: any = await service.findOne(
      'ord-payos-bigint',
      Role.ADMIN,
      'admin-1',
      null,
    );
    expect(oneRes.payosOrderCode).toBe(1735000001234);
    expect(() => JSON.stringify(oneRes)).not.toThrow();

    // 3. getMyOrders
    prismaMock.order.findMany.mockResolvedValueOnce([payosOrderRow]);
    const myRes: any = await service.getMyOrders('cust-1');
    expect(myRes[0].payosOrderCode).toBe(1735000001234);
    expect(() => JSON.stringify(myRes)).not.toThrow();

    // 4. assignBranch
    prismaMock.order.findUnique.mockResolvedValueOnce(payosOrderRow);
    prismaMock.branch.findUnique.mockResolvedValueOnce({ id: 'branch-b' });
    prismaMock.order.update.mockResolvedValueOnce({
      ...payosOrderRow,
      branchId: 'branch-b',
    });
    const assignedRes: any = await service.assignBranch(
      'ord-payos-bigint',
      { branchId: 'branch-b' },
      Role.ADMIN,
      null,
    );
    expect(assignedRes.payosOrderCode).toBe(1735000001234);
    expect(() => JSON.stringify(assignedRes)).not.toThrow();
  });
});
