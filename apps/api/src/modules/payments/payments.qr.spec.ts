import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  BatchStatus,
  DeliveryType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
  StorageType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calculateQrPaymentExpiresAt,
  PaymentsService,
} from './payments.service.js';
import { VietQrService } from './vietqr.service.js';

describe('PaymentsService — Mục 4 VietQR (Phương án 1)', () => {
  let prismaMock: any;
  let realtimeMock: any;
  let n8nMock: any;
  let service: PaymentsService;

  const baseOrder = {
    id: 'order-1',
    orderCode: 'CB-20261219-1234',
    userId: 'cust-1',
    branchId: 'branch-1',
    status: OrderStatus.PENDING,
    paymentMethod: PaymentMethod.VIETQR,
    paymentStatus: PaymentStatus.UNPAID,
    deliveryType: DeliveryType.EXPRESS_NOW,
    discountAmount: 0,
    shippingFee: 25000,
    totalAmount: 125000,
    paidAt: null,
    paymentReference: null,
    confirmedById: null,
    customerEmail: 'c@example.com',
    shippingAddress: { recipientName: 'An', phone: '0909' },
    createdAt: new Date('2026-12-19T01:00:00.000Z'),
    updatedAt: new Date('2026-12-19T01:00:00.000Z'),
    note: null,
    branch: { id: 'branch-1', name: 'Tower', region: 'HCM', address: 'Q7' },
    user: { id: 'cust-1', fullName: 'An', email: 'c@example.com', phone: '0909' },
    items: [
      {
        productId: 'p1',
        quantity: 4,
        unitPrice: 25000,
        product: { id: 'p1', name: 'Bánh tươi', storageType: StorageType.FRESH },
      },
    ],
  };

  beforeEach(() => {
    prismaMock = {
      $transaction: vi.fn(async (cb: any) => cb(prismaMock)),
      branch: { findMany: vi.fn(), findUnique: vi.fn() },
      branchPaymentConfig: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      inventoryBatch: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      product: { update: vi.fn() },
      order: {
        findUnique: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn(),
      },
    };
    realtimeMock = {
      emitOrderUpdated: vi.fn(),
      emitInventoryUpdated: vi.fn(),
      emitBranchUpdated: vi.fn(),
    };
    n8nMock = { emit: vi.fn().mockResolvedValue(undefined) };
    service = new PaymentsService(
      prismaMock,
      {} as any,
      new VietQrService(),
      realtimeMock,
      n8nMock,
    );
  });

  it('calculateQrPaymentExpiresAt: 2h bánh tươi, 24h bánh đông lạnh/khô', () => {
    const now = new Date('2026-12-19T00:00:00.000Z');
    expect(calculateQrPaymentExpiresAt(true, now).toISOString()).toBe(
      '2026-12-19T02:00:00.000Z',
    );
    expect(calculateQrPaymentExpiresAt(false, now).toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
  });

  it('upsertBranchConfig chuẩn hóa dữ liệu, lưu người sửa & không trả số tài khoản đầy đủ', async () => {
    prismaMock.branch.findUnique.mockResolvedValue({ id: 'branch-1', name: 'Tower' });
    prismaMock.branchPaymentConfig.upsert.mockImplementation(async (args: any) => ({
      id: 'cfg-1',
      branchId: 'branch-1',
      ...args.create,
      updatedBy: { id: 'admin-1', fullName: 'Admin', email: 'a@x.com' },
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    const res = await service.upsertBranchConfig(
      'branch-1',
      {
        bankCode: 'vcb',
        accountNumber: '0123 456 789',
        accountName: 'Cong ty Cobi Bread',
      },
      'admin-1',
    );

    const arg = prismaMock.branchPaymentConfig.upsert.mock.calls[0][0];
    expect(arg.create.bankBin).toBe('970436');
    expect(arg.create.accountNumber).toBe('0123456789');
    expect(arg.create.accountName).toBe('CONG TY COBI BREAD');
    expect(arg.create.updatedById).toBe('admin-1');
    expect(res.accountNumberMasked).toBe('******6789');
    expect((res as any).accountNumber).toBeUndefined();
  });

  it('getPublicQrAvailability không bao giờ trả accountNumber / accountName', async () => {
    prismaMock.branch.findMany.mockResolvedValue([
      {
        id: 'branch-1',
        name: 'Tower',
        region: 'HCM',
        paymentConfig: {
          isEnabled: true,
          bankCode: 'VCB',
          bankName: 'Vietcombank',
          paymentNote: null,
        },
      },
      { id: 'branch-2', name: 'Home', region: 'HCM', paymentConfig: null },
    ]);
    const res: any = await service.getPublicQrAvailability();
    expect(res[0].vietQrEnabled).toBe(true);
    expect(res[1].vietQrEnabled).toBe(false);
    expect(JSON.stringify(res)).not.toContain('accountNumber');
  });

  it('markOrderPaidOnce idempotent: lần 1 chuyển PAID + bắn order-created đúng 1 lần, lần 2 không bắn lại', async () => {
    const paid = {
      ...baseOrder,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
      paidAt: new Date(),
      paymentReference: 'FT123',
      confirmedById: 'admin-1',
    };
    prismaMock.order.findUnique
      .mockResolvedValueOnce(baseOrder)
      .mockResolvedValueOnce(paid);
    prismaMock.order.updateMany.mockResolvedValueOnce({ count: 1 });

    const first = await service.markOrderPaidOnce({
      orderId: 'order-1',
      confirmedById: 'admin-1',
      paymentReference: 'FT123',
      source: 'MANUAL_ADMIN',
    });
    expect(first.transitioned).toBe(true);
    expect(
      n8nMock.emit.mock.calls.filter((c: any[]) => c[0] === 'order-created'),
    ).toHaveLength(1);
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          confirmedById: 'admin-1',
          paymentReference: 'FT123',
        }),
      }),
    );

    prismaMock.order.findUnique.mockResolvedValueOnce(paid);
    const second = await service.markOrderPaidOnce({
      orderId: 'order-1',
      confirmedById: 'admin-1',
      source: 'MANUAL_ADMIN',
    });
    expect(second.transitioned).toBe(false);
    expect(second.alreadyPaid).toBe(true);
    expect(
      n8nMock.emit.mock.calls.filter((c: any[]) => c[0] === 'order-created'),
    ).toHaveLength(1);
    expect(prismaMock.order.updateMany).toHaveBeenCalledTimes(1);
  });

  it('markOrderPaidOnce race: claim count 0 -> không bắn thông báo', async () => {
    prismaMock.order.findUnique
      .mockResolvedValueOnce(baseOrder)
      .mockResolvedValueOnce({ ...baseOrder, paymentStatus: PaymentStatus.PAID });
    prismaMock.order.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await service.markOrderPaidOnce({
      orderId: 'order-1',
      source: 'BANK_WEBHOOK',
    });
    expect(res.transitioned).toBe(false);
    expect(n8nMock.emit).not.toHaveBeenCalled();
  });

  it('markOrderPaidOnce từ chối đơn đã hủy (400)', async () => {
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      status: OrderStatus.CANCELLED,
    });
    await expect(
      service.markOrderPaidOnce({ orderId: 'order-1', source: 'MANUAL_ADMIN' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('confirmManualTransferPayment: quyền theo role/chi nhánh & chỉ cho VIETQR/BANK_TRANSFER', async () => {
    await expect(
      service.confirmManualTransferPayment(
        'order-1',
        {},
        { userId: 'c', role: Role.CUSTOMER },
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce(baseOrder);
    await expect(
      service.confirmManualTransferPayment(
        'order-1',
        {},
        { userId: 'm1', role: Role.BRANCH_MANAGER, branchId: 'branch-other' },
      ),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentMethod: PaymentMethod.COD,
    });
    await expect(
      service.confirmManualTransferPayment(
        'order-1',
        {},
        { userId: 'admin-1', role: Role.ADMIN },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('expireSingleOrderIfOverdue: hủy đơn quá hạn, hoàn kho chỉ vào lô còn hạn & AVAILABLE', async () => {
    const now = new Date('2026-12-19T10:00:00.000Z');
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentExpiresAt: new Date('2026-12-19T09:00:00.000Z'),
      items: [
        { id: 'i1', productId: 'p1', batchId: 'b-valid', quantity: 3 },
        { id: 'i2', productId: 'p2', batchId: 'b-expired', quantity: 2 },
      ],
    });
    prismaMock.order.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.inventoryBatch.findUnique
      .mockResolvedValueOnce({
        id: 'b-valid',
        status: BatchStatus.AVAILABLE,
        expiresAt: new Date('2026-12-25T00:00:00.000Z'),
      })
      .mockResolvedValueOnce({
        id: 'b-expired',
        status: BatchStatus.AVAILABLE,
        expiresAt: new Date('2026-12-18T00:00:00.000Z'),
      });

    const res = await service.expireSingleOrderIfOverdue('order-1', now);

    expect(res.expired).toBe(true);
    expect(res.restoredQuantity).toBe(3);
    expect(res.skippedExpiredQuantity).toBe(2);
    expect(prismaMock.inventoryBatch.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.inventoryBatch.update).toHaveBeenCalledWith({
      where: { id: 'b-valid' },
      data: { quantity: { increment: 3 } },
    });
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: OrderStatus.CANCELLED },
      }),
    );
    // đơn QR chưa thanh toán bị hủy không gửi thông báo n8n
    expect(n8nMock.emit).not.toHaveBeenCalled();
  });

  it('expireSingleOrderIfOverdue: bỏ qua đơn chưa hết hạn hoặc đã PAID', async () => {
    const now = new Date('2026-12-19T10:00:00.000Z');
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentExpiresAt: new Date('2026-12-19T11:00:00.000Z'),
      items: [],
    });
    expect((await service.expireSingleOrderIfOverdue('order-1', now)).expired).toBe(
      false,
    );

    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentStatus: PaymentStatus.PAID,
      paymentExpiresAt: new Date('2026-12-19T09:00:00.000Z'),
      items: [],
    });
    expect((await service.expireSingleOrderIfOverdue('order-1', now)).expired).toBe(
      false,
    );
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });
});
