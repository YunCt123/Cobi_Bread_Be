import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PayosUnmatchedStatus,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatPayosDescription,
  generatePayosOrderCode,
  PayosService,
} from './payos.service.js';
import { PaymentsService } from './payments.service.js';
import { VietQrService } from './vietqr.service.js';
import { VnpayService } from './vnpay.service.js';

describe('PayOS integration (PaymentsService + PayosService)', () => {
  let service: PaymentsService;
  let prismaMock: any;
  let realtimeMock: any;
  let n8nMock: any;
  let payosMock: {
    isConfigured: ReturnType<typeof vi.fn>;
    createPaymentLink: ReturnType<typeof vi.fn>;
    getPaymentLink: ReturnType<typeof vi.fn>;
    verifyWebhook: ReturnType<typeof vi.fn>;
  };

  const originalEnv = { ...process.env };

  beforeEach(() => {
    prismaMock = {
      $transaction: vi.fn(async (cb: any) => cb(prismaMock)),
      order: {
        findUnique: vi.fn(),
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      inventoryBatch: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      payosUnmatchedPayment: {
        upsert: vi.fn().mockResolvedValue({ id: 'unmatched-1' }),
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(),
        groupBy: vi.fn().mockResolvedValue([]),
        update: vi.fn(),
      },
    };
    realtimeMock = {
      emitOrderUpdated: vi.fn(),
      emitPaymentStatus: vi.fn(),
      emitInventoryUpdated: vi.fn(),
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    payosMock = {
      isConfigured: vi.fn().mockReturnValue(true),
      createPaymentLink: vi.fn(),
      getPaymentLink: vi.fn(),
      verifyWebhook: vi.fn(),
    };
    service = new PaymentsService(
      prismaMock as any,
      new VnpayService(),
      new VietQrService(),
      realtimeMock as any,
      n8nMock as any,
      payosMock as any,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('formatPayosDescription removes dashes and keeps max 25 ASCII chars; generatePayosOrderCode stays safe integer', () => {
    expect(formatPayosDescription('CB-20261224-1234')).toBe('CB202612241234');
    expect(formatPayosDescription('CB-20261224-1234').length).toBe(14);
    expect(formatPayosDescription('đơn-hàng-quá-dài-1234567890123456').length).toBeLessThanOrEqual(25);

    const code = generatePayosOrderCode();
    expect(Number.isSafeInteger(code)).toBe(true);
    expect(code).toBeGreaterThan(0);
  });

  it('1. Chữ ký webhook sai -> 400 BadRequestException, đơn không đổi trạng thái', async () => {
    payosMock.verifyWebhook.mockRejectedValueOnce(new Error('Invalid signature'));

    await expect(
      service.handlePayosWebhook({
        code: '00',
        data: { orderCode: 1234567890 },
        signature: 'bad-sig',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.payosUnmatchedPayment.upsert).not.toHaveBeenCalled();
    expect(realtimeMock.emitPaymentStatus).not.toHaveBeenCalled();
  });

  it('2. Webhook đúng -> PAID đúng 1 lần, emit payment:status; gửi trùng lần 2 trả 200 không lặp PAID/thông báo', async () => {
    const orderRecord = {
      id: 'order-payos-1',
      orderCode: 'CB-20261224-1234',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.PAYOS,
      paymentStatus: PaymentStatus.UNPAID,
      paymentReference: null,
      totalAmount: 150000,
      shippingFee: 25000,
      discountAmount: 0,
      paymentExpiresAt: new Date(Date.now() + 2 * 3_600_000),
      shippingAddress: { recipientName: 'Khách', phone: '0901234567' },
      items: [
        {
          productId: 'prod-1',
          quantity: 5,
          unitPrice: 25000,
          product: { id: 'prod-1', name: 'Bánh Mì Kem', storageType: 'FRESH' },
        },
      ],
      branch: { id: 'branch-q7', name: 'CN Q7', region: 'HCM', address: 'Q7' },
      user: { id: 'cust-1', fullName: 'Khách', email: 'k@cobi.vn', phone: '0901' },
      updatedAt: new Date(),
      createdAt: new Date(),
    };

    payosMock.verifyWebhook.mockResolvedValue({
      orderCode: 1735000000123,
      amount: 150000,
      description: 'CB202612241234',
      accountNumber: '12345678',
      reference: 'FT2612240001',
      transactionDateTime: '2026-12-24 02:15:00',
      currency: 'VND',
      paymentLinkId: 'plink-1',
      code: '00',
      desc: 'Thành công',
    });

    // Lần 1: webhook findUnique -> markOrderPaidOnce findUnique(existing) -> tx findUnique(updated)
    prismaMock.order.findUnique
      .mockResolvedValueOnce(orderRecord)
      .mockResolvedValueOnce(orderRecord)
      .mockResolvedValueOnce({
        ...orderRecord,
        status: OrderStatus.PAID,
        paymentStatus: PaymentStatus.PAID,
        paymentReference: 'FT2612240001',
      });

    const first = await service.handlePayosWebhook({ fake: true });
    expect(first).toEqual({
      success: true,
      orderId: 'order-payos-1',
      transitioned: true,
      alreadyPaid: false,
    });
    expect(realtimeMock.emitPaymentStatus).toHaveBeenCalledWith({
      orderId: 'order-payos-1',
      status: 'PAID',
      paymentMethod: PaymentMethod.PAYOS,
      branchId: 'branch-q7',
      userId: 'cust-1',
    });

    // Đợi microtask async notification hoàn tất rồi xác nhận gọi đúng 1 lần order-created + 1 lần order-status
    await new Promise((r) => setTimeout(r, 10));
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({ orderCode: 'CB-20261224-1234' }),
    );
    expect(n8nMock.emit).toHaveBeenCalledTimes(2);

    // Lần 2: trùng webhook khi đơn đã PAID -> trả 200 alreadyPaid=true, KHÔNG lặp thông báo
    n8nMock.emit.mockClear();
    realtimeMock.emitPaymentStatus.mockClear();
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...orderRecord,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
      paymentReference: 'FT2612240001',
    });

    const second = await service.handlePayosWebhook({ fake: true });
    expect(second).toEqual({
      success: true,
      alreadyPaid: true,
      orderId: 'order-payos-1',
    });
    expect(n8nMock.emit).not.toHaveBeenCalled();
    expect(realtimeMock.emitPaymentStatus).not.toHaveBeenCalled();
  });

  it('3. Số tiền lệch (thiếu và thừa) -> không PAID, ghi unmatched, trả 200', async () => {
    const order = {
      id: 'order-payos-2',
      orderCode: 'CB-20261224-5678',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.PAYOS,
      paymentStatus: PaymentStatus.UNPAID,
      totalAmount: 100000,
      paymentExpiresAt: new Date(Date.now() + 2 * 3_600_000),
    };

    // Thiếu tiền
    payosMock.verifyWebhook.mockResolvedValueOnce({
      orderCode: 1735000000200,
      amount: 80000,
      reference: 'FT-UNDER-1',
      paymentLinkId: 'plink-2',
      currency: 'VND',
      description: 'CB202612245678',
      accountNumber: '123456',
      transactionDateTime: '2026-12-24 02:20:00',
      code: '00',
    });
    prismaMock.order.findUnique.mockResolvedValueOnce(order);

    const under = await service.handlePayosWebhook({});
    expect(under).toEqual({
      success: true,
      unmatched: true,
      reason: 'AMOUNT_UNDERPAID',
    });
    expect(prismaMock.payosUnmatchedPayment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { reference: 'FT-UNDER-1' },
        create: expect.objectContaining({
          amount: 80000,
          reason: 'AMOUNT_UNDERPAID',
          status: PayosUnmatchedStatus.UNMATCHED,
        }),
      }),
    );
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();

    // Thừa tiền
    payosMock.verifyWebhook.mockResolvedValueOnce({
      orderCode: 1735000000200,
      amount: 120000,
      reference: 'FT-OVER-1',
      paymentLinkId: 'plink-2',
      currency: 'VND',
      description: 'CB202612245678',
      accountNumber: '123456',
      transactionDateTime: '2026-12-24 02:21:00',
      code: '00',
    });
    prismaMock.order.findUnique.mockResolvedValueOnce(order);

    const over = await service.handlePayosWebhook({});
    expect(over).toEqual({
      success: true,
      unmatched: true,
      reason: 'AMOUNT_OVERPAID',
    });
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
  });

  it('4. orderCode không tồn tại -> ghi unmatched ORDER_NOT_FOUND, không crash, trả 200', async () => {
    payosMock.verifyWebhook.mockResolvedValueOnce({
      orderCode: 1735000099999,
      amount: 50000,
      reference: 'FT-MISSING-1',
      paymentLinkId: 'plink-x',
      currency: 'VND',
      description: 'UNKNOWN',
      accountNumber: '123456',
      transactionDateTime: '2026-12-24 02:25:00',
      code: '00',
    });
    prismaMock.order.findUnique.mockResolvedValueOnce(null);

    const res = await service.handlePayosWebhook({});
    expect(res).toEqual({
      success: true,
      unmatched: true,
      reason: 'ORDER_NOT_FOUND',
    });
    expect(prismaMock.payosUnmatchedPayment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { reference: 'FT-MISSING-1' },
        create: expect.objectContaining({
          reason: 'ORDER_NOT_FOUND',
        }),
      }),
    );
  });

  it('5. Thiếu env key -> PayosService.isConfigured() false, create-link trả payos_not_configured (503), webhook trả 503', async () => {
    delete process.env.PAYOS_CLIENT_ID;
    delete process.env.PAYOS_API_KEY;
    delete process.env.PAYOS_CHECKSUM_KEY;

    const realPayos = new PayosService();
    expect(realPayos.isConfigured()).toBe(false);
    expect(realPayos.getConfigStatus()).toEqual({
      configured: false,
      reason: 'payos_not_configured',
    });

    const degradedService = new PaymentsService(
      prismaMock as any,
      new VnpayService(),
      new VietQrService(),
      realtimeMock as any,
      n8nMock as any,
      realPayos,
    );

    await expect(
      degradedService.createPayosPaymentLink('order-1', null, '127.0.0.1'),
    ).rejects.toThrow(ServiceUnavailableException);

    await expect(degradedService.handlePayosWebhook({})).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('6. createPayosPaymentLink tái dùng link cũ khi còn PENDING và tạo mới khi chưa có link', async () => {
    const expiresAt = new Date(Date.now() + 2 * 3_600_000);

    // 6a. Đã có link cũ còn PENDING -> trả link cũ, không gọi createPaymentLink
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-reuse-1',
      orderCode: 'CB-20261224-2222',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.PAYOS,
      paymentStatus: PaymentStatus.UNPAID,
      totalAmount: 75000,
      paymentExpiresAt: expiresAt,
      payosOrderCode: BigInt(1735000001111),
      payosPaymentLinkId: 'plink-old',
      payosCheckoutUrl: 'https://pay.payos.vn/web/old',
      payosQrCode: 'qr-old',
    });
    payosMock.getPaymentLink.mockResolvedValueOnce({ status: 'PENDING' });

    const reused = await service.createPayosPaymentLink(
      'order-reuse-1',
      null,
      '127.0.0.1',
    );
    expect(reused.checkoutUrl).toBe('https://pay.payos.vn/web/old');
    expect(reused.qrCode).toBe('qr-old');
    expect(reused.orderCode).toBe(1735000001111);
    expect(payosMock.createPaymentLink).not.toHaveBeenCalled();

    // 6b. Đơn mới chưa có link -> lưu payosOrderCode trước rồi gọi payOS
    prismaMock.order.findUnique.mockResolvedValueOnce({
      id: 'order-new-1',
      orderCode: 'CB-20261224-3333',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.PAYOS,
      paymentStatus: PaymentStatus.UNPAID,
      totalAmount: 90000,
      paymentExpiresAt: expiresAt,
      payosOrderCode: null,
      payosPaymentLinkId: null,
      payosCheckoutUrl: null,
      payosQrCode: null,
    });
    prismaMock.order.update.mockResolvedValue({});
    payosMock.createPaymentLink.mockResolvedValueOnce({
      paymentLinkId: 'plink-new',
      checkoutUrl: 'https://pay.payos.vn/web/new',
      qrCode: 'qr-new',
      accountNumber: '11223344',
      accountName: 'COBI BREAD',
      description: 'CB202612243333',
      expiredAt: Math.floor(expiresAt.getTime() / 1000),
    });

    const created = await service.createPayosPaymentLink(
      'order-new-1',
      null,
      '127.0.0.1',
    );
    expect(created.amount).toBe(90000);
    expect(created.description).toBe('CB202612243333');
    expect(created.checkoutUrl).toBe('https://pay.payos.vn/web/new');
    expect(created.accountNumber).toBe('11223344');
    expect(prismaMock.order.update).toHaveBeenCalledTimes(2);
  });

  it('7. getPayosStatus trả đúng { configured: boolean } không lộ bất kỳ khóa nào', () => {
    payosMock.isConfigured.mockReturnValueOnce(true);
    expect(service.getPayosStatus()).toEqual({ configured: true });

    payosMock.isConfigured.mockReturnValueOnce(false);
    expect(service.getPayosStatus()).toEqual({ configured: false });
  });
});
