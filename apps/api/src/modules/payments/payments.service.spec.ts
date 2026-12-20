import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DeliveryType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
  StorageType,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsService } from './payments.service.js';
import { VietQrService } from './vietqr.service.js';
import { VnpayService } from './vnpay.service.js';

describe('VnpayService & PaymentsService (BE-5)', () => {
  const originalEnv = { ...process.env };
  let vnpayService: VnpayService;
  let paymentsService: PaymentsService;
  let prismaMock: {
    $transaction: ReturnType<typeof vi.fn>;
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
    };
    order: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
  let realtimeMock: { emitOrderUpdated: ReturnType<typeof vi.fn> };
  let n8nMock: { emit: ReturnType<typeof vi.fn> };

  const setSandboxEnv = () => {
    process.env.VNPAY_TMN_CODE = 'TESTTMN01';
    process.env.VNPAY_HASH_SECRET = 'SUPER_SECRET_SANDBOX_KEY_123456';
    process.env.VNPAY_PAYMENT_URL =
      'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html';
    process.env.VNPAY_RETURN_URL = 'http://localhost:3000/checkout/vnpay-return';
    process.env.VNPAY_IPN_URL = 'https://api.example.com/payments/vnpay/ipn';
  };

  beforeEach(() => {
    process.env = { ...originalEnv };
    vnpayService = new VnpayService();
    prismaMock = {
      $transaction: vi.fn(async (cb: (tx: typeof prismaMock) => Promise<any>) =>
        cb(prismaMock),
      ),
      inventoryBatch: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      order: {
        findUnique: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
    };
    realtimeMock = {
      emitOrderUpdated: vi.fn(),
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    paymentsService = new PaymentsService(
      prismaMock as any,
      vnpayService,
      new VietQrService(),
      realtimeMock as any,
      n8nMock as any,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('should throw 503 ServiceUnavailableException listing missing env vars when VNPAY config is incomplete', () => {
    delete process.env.VNPAY_TMN_CODE;
    delete process.env.VNPAY_HASH_SECRET;
    delete process.env.VNPAY_PAYMENT_URL;
    delete process.env.VNPAY_RETURN_URL;
    delete process.env.VNPAY_IPN_URL;

    expect(() => vnpayService.getConfig()).toThrow(ServiceUnavailableException);
    try {
      vnpayService.getConfig();
    } catch (err: any) {
      expect(err.message).toContain('VNPAY_TMN_CODE');
      expect(err.message).toContain('VNPAY_HASH_SECRET');
      expect(err.message).toContain('VNPAY_PAYMENT_URL');
      expect(err.message).toContain('VNPAY_RETURN_URL');
      expect(err.message).toContain('VNPAY_IPN_URL');
    }
  });

  it('createPaymentUrl should build valid VNPAY 2.1.0 URL with unique TxnRef and self-verifiable HMAC-SHA512 signature', () => {
    setSandboxEnv();
    const fixedNow = new Date('2026-12-10T07:00:00.000Z'); // 14:00:00 VN

    const first = vnpayService.createPaymentUrl({
      orderCode: 'CB-20261210-1234',
      totalAmount: 150000,
      ipAddr: '::ffff:192.168.1.5',
      now: fixedNow,
    });
    const second = vnpayService.createPaymentUrl({
      orderCode: 'CB-20261210-1234',
      totalAmount: 150000,
      ipAddr: '::1',
      now: new Date(fixedNow.getTime() + 1000),
    });

    expect(first.txnRef).not.toBe(second.txnRef);
    expect(first.createDate).toBe('20261210140000');
    expect(first.expireDate).toBe('20261210141500');

    const parsed = new URL(first.paymentUrl);
    expect(parsed.origin + parsed.pathname).toBe(
      'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
    );
    expect(parsed.searchParams.get('vnp_Version')).toBe('2.1.0');
    expect(parsed.searchParams.get('vnp_Command')).toBe('pay');
    expect(parsed.searchParams.get('vnp_Amount')).toBe('15000000');
    expect(parsed.searchParams.get('vnp_CurrCode')).toBe('VND');
    expect(parsed.searchParams.get('vnp_IpAddr')).toBe('192.168.1.5');
    expect(parsed.searchParams.get('vnp_OrderType')).toBe('other');

    const paramsObj: Record<string, string> = {};
    parsed.searchParams.forEach((value, key) => {
      paramsObj[key] = value;
    });
    expect(vnpayService.verifySignature(paramsObj)).toBe(true);

    // Tamper amount -> signature must fail
    expect(
      vnpayService.verifySignature({ ...paramsObj, vnp_Amount: '100' }),
    ).toBe(false);
  });

  it('createVnpayPaymentForOrder should enforce owner, BANK_TRANSFER, unpaid checks', async () => {
    setSandboxEnv();
    const baseOrder = {
      id: 'order-1',
      orderCode: 'CB-20261210-1234',
      userId: 'cust-1',
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: PaymentStatus.UNPAID,
      status: OrderStatus.PENDING,
      totalAmount: 200000,
    };

    prismaMock.order.findUnique.mockResolvedValueOnce(baseOrder);
    const res = await paymentsService.createVnpayPaymentForOrder(
      'order-1',
      Role.CUSTOMER,
      'cust-1',
      '127.0.0.1',
    );
    expect(res.paymentUrl).toContain('sandbox.vnpayment.vn');
    expect(res.amount).toBe(200000);

    // Wrong owner -> 403
    prismaMock.order.findUnique.mockResolvedValueOnce(baseOrder);
    await expect(
      paymentsService.createVnpayPaymentForOrder(
        'order-1',
        Role.CUSTOMER,
        'other-cust',
      ),
    ).rejects.toThrow(ForbiddenException);

    // COD order -> 400
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentMethod: PaymentMethod.COD,
    });
    await expect(
      paymentsService.createVnpayPaymentForOrder(
        'order-1',
        Role.CUSTOMER,
        'cust-1',
      ),
    ).rejects.toThrow(BadRequestException);

    // Already PAID -> 400
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...baseOrder,
      paymentStatus: PaymentStatus.PAID,
    });
    await expect(
      paymentsService.createVnpayPaymentForOrder(
        'order-1',
        Role.CUSTOMER,
        'cust-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('handleVnpayIpn should cover RspCode 97, 01, 04, 00 (success & failure), and 02 (idempotent)', async () => {
    setSandboxEnv();
    const secret = process.env.VNPAY_HASH_SECRET!;

    const buildSignedIpn = (fields: Record<string, string>) => {
      const { secureHash } = vnpayService.signParams(fields, secret);
      return { ...fields, vnp_SecureHash: secureHash };
    };

    // 1. Invalid signature -> RspCode 97
    const invalidSigRes = await paymentsService.handleVnpayIpn({
      vnp_TxnRef: 'CB-20261210-1234_1',
      vnp_Amount: '15000000',
      vnp_ResponseCode: '00',
      vnp_SecureHash: 'deadbeef',
    });
    expect(invalidSigRes).toEqual({
      RspCode: '97',
      Message: 'Invalid signature',
    });

    // 2. Order not found -> RspCode 01
    prismaMock.order.findUnique.mockResolvedValueOnce(null);
    const notFoundRes = await paymentsService.handleVnpayIpn(
      buildSignedIpn({
        vnp_TxnRef: 'CB-20261210-9999_1',
        vnp_Amount: '15000000',
        vnp_ResponseCode: '00',
        vnp_TransactionNo: 'VNP999',
      }),
    );
    expect(notFoundRes).toEqual({
      RspCode: '01',
      Message: 'Order not found',
    });

    const unpaidOrder = {
      id: 'order-1',
      orderCode: 'CB-20261210-1234',
      userId: 'cust-1',
      branchId: 'branch-q7',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: PaymentStatus.UNPAID,
      deliveryType: DeliveryType.EXPRESS_NOW,
      discountAmount: 0,
      shippingFee: 25000,
      totalAmount: 150000,
      items: [
        {
          productId: 'prod-1',
          quantity: 5,
          unitPrice: 25000,
          product: {
            id: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            storageType: StorageType.FRESH,
          },
        },
      ],
      paymentReference: null,
      paidAt: null,
      createdAt: new Date('2026-12-10T07:00:00.000Z'),
      customerEmail: 'cust@example.com',
      shippingAddress: {
        recipientName: 'An',
        phone: '0909',
        address: 'Q7',
      },
      note: null,
      branch: {
        id: 'branch-q7',
        name: 'Cobi Tower',
        region: 'Hồ Chí Minh',
        address: '69 Hoàng Văn Thái',
      },
      user: { id: 'cust-1', fullName: 'An', email: 'cust@example.com', phone: '0909' },
    };

    // 3. Invalid amount -> RspCode 04
    prismaMock.order.findUnique.mockResolvedValueOnce(unpaidOrder);
    const wrongAmtRes = await paymentsService.handleVnpayIpn(
      buildSignedIpn({
        vnp_TxnRef: 'CB-20261210-1234_1',
        vnp_Amount: '10000000',
        vnp_ResponseCode: '00',
        vnp_TransactionNo: 'VNP004',
      }),
    );
    expect(wrongAmtRes).toEqual({
      RspCode: '04',
      Message: 'Invalid amount',
    });

    // 4. Gateway failed (vnp_ResponseCode = '24') -> keep UNPAID, return RspCode 00
    prismaMock.order.findUnique.mockResolvedValueOnce(unpaidOrder);
    const failedPayRes = await paymentsService.handleVnpayIpn(
      buildSignedIpn({
        vnp_TxnRef: 'CB-20261210-1234_2',
        vnp_Amount: '15000000',
        vnp_ResponseCode: '24',
        vnp_TransactionStatus: '02',
        vnp_TransactionNo: '0',
      }),
    );
    expect(failedPayRes).toEqual({
      RspCode: '00',
      Message: 'Confirm Success',
    });
    expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
    expect(n8nMock.emit).not.toHaveBeenCalled();

    // 5. Success (vnp_ResponseCode = '00') -> atomic UNPAID -> PAID + emit order-created (1 lần) & order-status -> RspCode 00
    const paidOrderSnapshot = {
      ...unpaidOrder,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
      paidAt: new Date('2026-12-10T07:05:00.000Z'),
      paymentReference: 'VNP142536',
      updatedAt: new Date('2026-12-10T07:05:00.000Z'),
    };
    prismaMock.order.findUnique
      .mockResolvedValueOnce(unpaidOrder)
      .mockResolvedValueOnce(unpaidOrder)
      .mockResolvedValueOnce(paidOrderSnapshot);
    prismaMock.order.updateMany.mockResolvedValueOnce({ count: 1 });
    prismaMock.inventoryBatch.findMany.mockResolvedValueOnce([
      { productId: 'prod-1', quantity: 9 },
    ]);
    const ipnSuccessParams = buildSignedIpn({
      vnp_TxnRef: 'CB-20261210-1234_3',
      vnp_Amount: '15000000',
      vnp_ResponseCode: '00',
      vnp_TransactionStatus: '00',
      vnp_TransactionNo: 'VNP142536',
      vnp_PayDate: '20261210140500',
    });
    const successRes = await paymentsService.handleVnpayIpn(ipnSuccessParams);
    expect(successRes).toEqual({
      RspCode: '00',
      Message: 'Confirm Success',
    });
    expect(prismaMock.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'order-1',
          paymentStatus: PaymentStatus.UNPAID,
        }),
        data: expect.objectContaining({
          paymentStatus: PaymentStatus.PAID,
          status: OrderStatus.PAID,
          paymentReference: 'VNP142536',
        }),
      }),
    );
    expect(realtimeMock.emitOrderUpdated).toHaveBeenCalledTimes(1);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-created',
      expect.objectContaining({
        event: 'order-created',
        orderId: 'order-1',
        orderCode: 'CB-20261210-1234',
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        paymentStatus: PaymentStatus.PAID,
        subtotal: 125000,
        discountAmount: 0,
        shippingFee: 25000,
        totalAmount: 150000,
        totalItems: 5,
        hasFreshItems: true,
        items: [
          expect.objectContaining({
            productId: 'prod-1',
            name: 'Bánh Mì Kem Tươi',
            quantity: 5,
            remainingBranchStock: 9,
          }),
        ],
      }),
    );
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'order-status',
      expect.objectContaining({
        orderCode: 'CB-20261210-1234',
        paymentStatus: PaymentStatus.PAID,
        paymentReference: 'VNP142536',
        subtotal: 125000,
        discountAmount: 0,
        shippingFee: 25000,
        totalAmount: 150000,
      }),
    );

    // 6. Duplicate IPN call (sequential) -> RspCode 02 (idempotent, NO extra DB update or webhook!)
    prismaMock.order.findUnique.mockResolvedValueOnce({
      ...unpaidOrder,
      status: OrderStatus.PAID,
      paymentStatus: PaymentStatus.PAID,
      paymentReference: 'VNP142536',
    });
    const dupRes = await paymentsService.handleVnpayIpn(ipnSuccessParams);
    expect(dupRes).toEqual({
      RspCode: '02',
      Message: 'Order already confirmed',
    });
    expect(prismaMock.order.updateMany).toHaveBeenCalledTimes(1);
    expect(realtimeMock.emitOrderUpdated).toHaveBeenCalledTimes(1);
    expect(
      n8nMock.emit.mock.calls.filter((c) => c[0] === 'order-created'),
    ).toHaveLength(1);

    // 7. Concurrent duplicate IPN race (findUnique saw UNPAID, but atomic updateMany returns count: 0) -> RspCode 02, NO extra webhook!
    prismaMock.order.findUnique
      .mockResolvedValueOnce(unpaidOrder)
      .mockResolvedValueOnce(unpaidOrder)
      .mockResolvedValueOnce({
        ...unpaidOrder,
        status: OrderStatus.PAID,
        paymentStatus: PaymentStatus.PAID,
      });
    prismaMock.order.updateMany.mockResolvedValueOnce({ count: 0 });
    const raceRes = await paymentsService.handleVnpayIpn(ipnSuccessParams);
    expect(raceRes).toEqual({
      RspCode: '02',
      Message: 'Order already confirmed',
    });
    expect(
      n8nMock.emit.mock.calls.filter((c) => c[0] === 'order-created'),
    ).toHaveLength(1);
    expect(realtimeMock.emitOrderUpdated).toHaveBeenCalledTimes(1);
  });

  it('verifyVnpayReturn should validate signature and return current DB order payment state', async () => {
    setSandboxEnv();
    const fields = {
      vnp_TxnRef: 'CB-20261210-1234_3',
      vnp_Amount: '15000000',
      vnp_ResponseCode: '00',
      vnp_TransactionStatus: '00',
      vnp_TransactionNo: 'VNP142536',
    };
    const { secureHash } = vnpayService.signParams(
      fields,
      process.env.VNPAY_HASH_SECRET!,
    );
    prismaMock.order.findUnique.mockResolvedValue({
      id: 'order-1',
      orderCode: 'CB-20261210-1234',
      status: OrderStatus.PAID,
      paymentMethod: PaymentMethod.BANK_TRANSFER,
      paymentStatus: PaymentStatus.PAID,
      totalAmount: 150000,
      paidAt: new Date('2026-12-10T07:05:00.000Z'),
      paymentReference: 'VNP142536',
    });

    const res = await paymentsService.verifyVnpayReturn({
      ...fields,
      vnp_SecureHash: secureHash,
    });
    expect(res.isValidSignature).toBe(true);
    expect(res.isGatewaySuccess).toBe(true);
    expect(res.amount).toBe(150000);
    expect(res.order?.paymentStatus).toBe(PaymentStatus.PAID);
  });
});
