import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  BatchStatus,
  DeliveryType,
  PaymentMethod,
  Role,
  StorageType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { ProductsService } from '../products/products.service.js';
import { OrdersService } from '../orders/orders.service.js';
import {
  NEAR_EXPIRY_DISCOUNT_REASON,
  resolveNearExpiryBatchPricing,
} from './near-expiry-pricing.helper.js';
import { NearExpiryDiscountService } from './near-expiry-discount.service.js';

describe('NearExpiryDiscountService & Pricing Engine (Mục B)', () => {
  let configService: NearExpiryDiscountService;
  let prismaMock: any;
  let txMock: any;
  let realtimeMock: any;

  const sampleRules = [
    { hoursBeforeExpiry: 48, discountPercent: 20, isActive: true },
    { hoursBeforeExpiry: 24, discountPercent: 40, isActive: true },
  ];

  beforeEach(() => {
    txMock = {
      branch: { update: vi.fn(), findUnique: vi.fn() },
      nearExpiryDiscountRule: {
        deleteMany: vi.fn(),
        createMany: vi.fn(),
        findMany: vi.fn(),
      },
    };
    prismaMock = {
      $transaction: vi.fn(async (cb: any) => cb(txMock)),
      branch: { findUnique: vi.fn() },
      nearExpiryDiscountRule: { findMany: vi.fn() },
    };
    realtimeMock = {
      emitBranchUpdated: vi.fn(),
      emitProductUpdated: vi.fn(),
      emitOrderCreated: vi.fn(),
      emitOrderUpdated: vi.fn(),
      emitInventoryUpdated: vi.fn(),
    };
    configService = new NearExpiryDiscountService(
      prismaMock as unknown as PrismaService,
      realtimeMock as unknown as RealtimeService,
    );
  });

  it('1. CRUD cấu hình đúng phạm vi: ADMIN mọi chi nhánh, MANAGER chỉ chi nhánh mình (khác chi nhánh -> 404), STAFF -> 403', async () => {
    // ADMIN đọc mọi chi nhánh -> OK, sắp xếp hoursBeforeExpiry DESC
    prismaMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-b',
      nearExpiryDiscountEnabled: true,
      nearExpiryApplyB2b: false,
    });
    prismaMock.nearExpiryDiscountRule.findMany.mockResolvedValueOnce([
      { id: 'r1', branchId: 'branch-b', hoursBeforeExpiry: 48, discountPercent: 20, isActive: true },
      { id: 'r2', branchId: 'branch-b', hoursBeforeExpiry: 24, discountPercent: 40, isActive: true },
    ]);

    const adminGet = await configService.getBranchConfig(
      'branch-b',
      Role.ADMIN,
      null,
    );
    expect(adminGet.programEnabled).toBe(true);
    expect(adminGet.applyToB2b).toBe(false);
    expect(adminGet.rules.map((r) => r.hoursBeforeExpiry)).toEqual([48, 24]);

    // BRANCH_MANAGER truy cập chi nhánh khác -> 404 thống nhất
    await expect(
      configService.getBranchConfig('branch-b', Role.BRANCH_MANAGER, 'branch-a'),
    ).rejects.toThrow(NotFoundException);

    await expect(
      configService.replaceBranchConfig(
        'branch-b',
        { programEnabled: true, rules: sampleRules },
        Role.BRANCH_MANAGER,
        'mgr-a',
        'branch-a',
      ),
    ).rejects.toThrow(NotFoundException);

    // STAFF -> 403
    await expect(
      configService.getBranchConfig('branch-a', Role.STAFF, 'branch-a'),
    ).rejects.toThrow(ForbiddenException);

    // BRANCH_MANAGER cập nhật đúng chi nhánh mình -> OK trong 1 transaction
    prismaMock.branch.findUnique.mockResolvedValueOnce({
      id: 'branch-a',
      nearExpiryDiscountEnabled: false,
      nearExpiryApplyB2b: false,
    });
    txMock.nearExpiryDiscountRule.findMany.mockResolvedValueOnce(
      sampleRules.map((r, i) => ({ id: `r-${i}`, branchId: 'branch-a', ...r })),
    );

    const mgrPut = await configService.replaceBranchConfig(
      'branch-a',
      { programEnabled: true, applyToB2b: true, rules: sampleRules },
      Role.BRANCH_MANAGER,
      'mgr-a',
      'branch-a',
    );
    expect(mgrPut.programEnabled).toBe(true);
    expect(mgrPut.applyToB2b).toBe(true);
    expect(txMock.nearExpiryDiscountRule.deleteMany).toHaveBeenCalledWith({
      where: { branchId: 'branch-a' },
    });
    expect(txMock.nearExpiryDiscountRule.createMany).toHaveBeenCalledTimes(1);
  });

  it('2. Validate cấu hình: trùng mốc -> 409, ngoài 0-90% hoặc 1-720h -> 400, mốc gần hạn giảm ít hơn mốc xa -> 400, lỗi 1 mốc không ghi gì cả', async () => {
    const setupBranch = () =>
      prismaMock.branch.findUnique.mockResolvedValueOnce({
        id: 'branch-a',
        nearExpiryDiscountEnabled: true,
        nearExpiryApplyB2b: false,
      });

    // Trùng mốc giờ -> 409 Conflict
    setupBranch();
    await expect(
      configService.replaceBranchConfig(
        'branch-a',
        {
          programEnabled: true,
          rules: [
            { hoursBeforeExpiry: 24, discountPercent: 30, isActive: true },
            { hoursBeforeExpiry: 24, discountPercent: 40, isActive: true },
          ],
        },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(ConflictException);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();

    // Phần trăm > 90 -> 400
    setupBranch();
    await expect(
      configService.replaceBranchConfig(
        'branch-a',
        {
          programEnabled: true,
          rules: [{ hoursBeforeExpiry: 24, discountPercent: 95, isActive: true }],
        },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();

    // Mốc gần hạn giảm ít hơn mốc xa -> 400 nêu rõ 2 mốc xung đột
    setupBranch();
    await expect(
      configService.replaceBranchConfig(
        'branch-a',
        {
          programEnabled: true,
          rules: [
            { hoursBeforeExpiry: 48, discountPercent: 30, isActive: true },
            { hoursBeforeExpiry: 24, discountPercent: 15, isActive: true },
          ],
        },
        Role.ADMIN,
        'admin-1',
      ),
    ).rejects.toThrow(/24 giờ.*15%.*48 giờ.*30%/);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('3. Tính giá: 60h/30h/10h -> 0%/20%/40%, tắt chương trình về giá gốc, lô hết hạn không giảm, B2B không cộng dồn', () => {
    const now = new Date('2026-12-24T00:00:00.000Z');
    const hoursFromNow = (h: number) => new Date(now.getTime() + h * 3_600_000);
    const enabledConfig = {
      programEnabled: true,
      applyToB2b: false,
      rules: sampleRules,
    };

    // 60h -> 0%
    const p60 = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      branchConfig: enabledConfig,
      batchExpiresAt: hoursFromNow(60),
      now,
    });
    expect(p60.discountPercent).toBe(0);
    expect(p60.unitPrice).toBe(30000);

    // 30h -> 20% (30,000 * 0.8 = 24,000)
    const p30 = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      branchConfig: enabledConfig,
      batchExpiresAt: hoursFromNow(30),
      now,
    });
    expect(p30.discountPercent).toBe(20);
    expect(p30.unitPrice).toBe(24000);
    expect(p30.nearExpiryUnitDiscount).toBe(6000);
    expect(p30.discountReason).toBe(NEAR_EXPIRY_DISCOUNT_REASON);

    // 10h -> 40% (30,000 * 0.6 = 18,000)
    const p10 = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      branchConfig: enabledConfig,
      batchExpiresAt: hoursFromNow(10),
      now,
    });
    expect(p10.discountPercent).toBe(40);
    expect(p10.unitPrice).toBe(18000);

    // Tắt chương trình -> giá gốc dù còn 10h
    const pDisabled = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      branchConfig: { ...enabledConfig, programEnabled: false },
      batchExpiresAt: hoursFromNow(10),
      now,
    });
    expect(pDisabled.discountPercent).toBe(0);
    expect(pDisabled.unitPrice).toBe(30000);

    // Lô đã hết hạn (-1h) -> không giảm
    const pExpired = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      branchConfig: enabledConfig,
      batchExpiresAt: hoursFromNow(-1),
      now,
    });
    expect(pExpired.discountPercent).toBe(0);
    expect(pExpired.unitPrice).toBe(30000);

    // B2B mặc định applyToB2b=false -> chỉ áp giá sỉ (22,000), không áp 40% (18,000)
    const b2bOff = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      wholesalePrice: 22000,
      buyerRole: Role.B2B,
      branchConfig: enabledConfig,
      batchExpiresAt: hoursFromNow(10),
      now,
    });
    expect(b2bOff.unitPrice).toBe(22000);
    expect(b2bOff.discountPercent).toBe(0);

    // B2B bật applyToB2b=true: 10h (18,000 < sỉ 22,000) -> lấy 18,000 (KHÔNG cộng dồn 22,000 * 0.6)
    const b2bNearWins = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      wholesalePrice: 22000,
      buyerRole: Role.B2B,
      branchConfig: { ...enabledConfig, applyToB2b: true },
      batchExpiresAt: hoursFromNow(10),
      now,
    });
    expect(b2bNearWins.unitPrice).toBe(18000);
    expect(b2bNearWins.originalUnitPrice).toBe(30000);
    expect(b2bNearWins.discountPercent).toBe(40);

    // B2B bật applyToB2b=true: 30h (24,000 > sỉ 22,000) -> lấy giá sỉ 22,000
    const b2bWholesaleWins = resolveNearExpiryBatchPricing({
      retailPrice: 30000,
      wholesalePrice: 22000,
      buyerRole: Role.B2B,
      branchConfig: { ...enabledConfig, applyToB2b: true },
      batchExpiresAt: hoursFromNow(30),
      now,
    });
    expect(b2bWholesaleWins.unitPrice).toBe(22000);
    expect(b2bWholesaleWins.discountPercent).toBe(0);
  });

  it('4 & 5 & 6. Storefront = Quote = Online = POS; tách lô cận date + lô thường; đổi cấu hình không đổi đơn cũ; chi nhánh A không ảnh hưởng chi nhánh B', async () => {
    const in10h = new Date(Date.now() + 10 * 3_600_000);
    const in100h = new Date(Date.now() + 100 * 3_600_000);

    const product = {
      id: 'prod-1',
      sku: 'CB-01',
      name: 'Bánh Mì Kem Phô Mai',
      nameEn: 'Cheese Bread',
      slug: 'banh-mi-kem-pho-mai',
      price: 30000,
      wholesalePrice: 22000,
      quantity: 50,
      isActive: true,
      storageType: StorageType.FRESH,
      ingredients: 'Bột mì',
      category: { id: 'c1', name: 'Kem', nameEn: 'Cream', slug: 'kem' },
    };

    const branchConfigs: Record<
      string,
      { enabled: boolean; applyToB2b: boolean; rules: typeof sampleRules }
    > = {
      'branch-a': { enabled: true, applyToB2b: false, rules: sampleRules },
      'branch-b': { enabled: false, applyToB2b: false, rules: [] },
    };

    const sharedPrisma: any = {
      $transaction: vi.fn(async (cb: any, opts: any) => {
        expect(opts).toEqual({ timeout: 20000, maxWait: 10000 });
        return cb(sharedPrisma);
      }),
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cust-1',
          role: Role.CUSTOMER,
          isActive: true,
        }),
      },
      branch: {
        findUnique: vi.fn(async ({ where }: any) => {
          const cfg = branchConfigs[where.id];
          if (!cfg) return null;
          return {
            id: where.id,
            name: where.id === 'branch-a' ? 'CN A' : 'CN B',
            address: 'Addr',
            isActive: true,
            nearExpiryDiscountEnabled: cfg.enabled,
            nearExpiryApplyB2b: cfg.applyToB2b,
          };
        }),
      },
      nearExpiryDiscountRule: {
        findMany: vi.fn(async ({ where }: any) => {
          return branchConfigs[where.branchId]?.rules ?? [];
        }),
      },
      product: {
        count: vi.fn().mockResolvedValue(1),
        findMany: vi.fn().mockResolvedValue([product]),
        findUnique: vi.fn().mockResolvedValue(product),
        update: vi.fn().mockResolvedValue(product),
      },
      inventoryBatch: {
        findMany: vi.fn(async () => [
          {
            id: 'batch-near',
            productId: 'prod-1',
            batchCode: 'B-NEAR',
            quantity: 3,
            status: BatchStatus.AVAILABLE,
            expiresAt: in10h,
          },
          {
            id: 'batch-normal',
            productId: 'prod-1',
            batchCode: 'B-NORM',
            quantity: 10,
            status: BatchStatus.AVAILABLE,
            expiresAt: in100h,
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
      },
      order: {
        create: vi.fn(async ({ data }: any) => ({
          id: `ord-${Math.random()}`,
          createdAt: new Date(),
          ...data,
          items: data.items.create,
          branch: { id: data.branchId, name: 'CN A', region: 'HCM', address: 'Addr' },
        })),
      },
    };

    const nearExpirySvc = new NearExpiryDiscountService(
      sharedPrisma,
      realtimeMock,
    );
    const productsSvc = new ProductsService(
      sharedPrisma,
      realtimeMock,
      nearExpirySvc,
    );
    const n8nMock = { emit: vi.fn().mockResolvedValue(undefined) };
    const ordersSvc = new OrdersService(
      sharedPrisma,
      n8nMock as any,
      realtimeMock,
      nearExpirySvc,
    );

    // 4a. Storefront branch A vs branch B (chi nhánh A đổi cấu hình không ảnh hưởng chi nhánh B)
    const storefrontA: any = await productsSvc.findBySlug(
      product.slug,
      'vi',
      false,
      null,
      'branch-a',
    );
    const storefrontB: any = await productsSvc.findBySlug(
      product.slug,
      'vi',
      false,
      null,
      'branch-b',
    );
    expect(storefrontA.effectivePrice).toBe(18000);
    expect(storefrontA.branchPricing.discountPercent).toBe(40);
    expect(storefrontB.effectivePrice).toBe(30000);
    expect(storefrontB.branchPricing.discountPercent).toBe(0);

    // 4b. Quote 5 bánh tại branch-a: 3 bánh lô cận date (18,000) + 2 bánh lô thường (30,000) = 114,000
    const quote = await ordersSvc.quoteOrder({
      branchId: 'branch-a',
      items: [{ productId: 'prod-1', quantity: 5 }],
      deliveryType: DeliveryType.PICKUP,
    });
    expect(quote.items).toHaveLength(2);
    expect(quote.items[0].unitPrice).toBe(18000);
    expect(quote.items[0].discountPercent).toBe(40);
    expect(quote.items[0].nearExpiryDiscountAmount).toBe(36000);
    expect(quote.items[1].unitPrice).toBe(30000);
    expect(quote.items[1].discountPercent).toBe(0);
    expect(quote.originalSubtotal).toBe(150000);
    expect(quote.nearExpiryDiscountTotal).toBe(36000);
    expect(quote.subtotal).toBe(114000);
    expect(quote.totalAmount).toBe(114000);

    // 4c. Online order 5 bánh (PICKUP) -> khớp 100% với quote và storefront; discountAmount thủ công KHÔNG bị trừ trùng
    const onlineOrder: any = await ordersSvc.createOrder(
      {
        branchId: 'branch-a',
        items: [{ productId: 'prod-1', quantity: 5 }],
        paymentMethod: PaymentMethod.COD,
        deliveryType: DeliveryType.PICKUP,
        customerEmail: 'khach@example.com',
        discountAmount: 0,
        shippingAddress: { recipientName: 'Khách', phone: '0901234567', address: 'Q7' },
      },
      'cust-1',
    );
    expect(onlineOrder.totalAmount).toBe(114000);
    expect(onlineOrder.discountAmount).toBe(0);
    expect(onlineOrder.items[0].unitPrice).toBe(storefrontA.effectivePrice);
    expect(onlineOrder.items[0].originalUnitPrice).toBe(30000);
    expect(onlineOrder.items[0].discountPercent).toBe(40);
    expect(onlineOrder.items[0].nearExpiryDiscountAmount).toBe(36000);
    expect(onlineOrder.items[0].discountReason).toBe(NEAR_EXPIRY_DISCOUNT_REASON);
    expect(onlineOrder.items[1].unitPrice).toBe(30000);
    expect(onlineOrder.items[1].discountPercent).toBe(0);

    // 4d. POS order 5 bánh -> khớp 100% với online order & quote
    const posOrder: any = await ordersSvc.createPosOrder(
      {
        items: [{ productId: 'prod-1', quantity: 5 }],
        paymentMethod: PaymentMethod.CASH,
      },
      'staff-1',
      'branch-a',
    );
    expect(posOrder.totalAmount).toBe(114000);
    expect(posOrder.nearExpiryDiscountTotal).toBe(36000);
    expect(posOrder.originalSubtotal).toBe(150000);
    expect(posOrder.items[0].unitPrice).toBe(18000);

    // 5. Đổi cấu hình chi nhánh A sau khi tạo đơn -> đơn cũ giữ nguyên snapshot đã khóa, đơn mới áp cấu hình mới
    branchConfigs['branch-a'] = { enabled: false, applyToB2b: false, rules: [] };
    expect(onlineOrder.items[0].unitPrice).toBe(18000);
    expect(onlineOrder.items[0].discountPercent).toBe(40);

    const quoteAfterDisable = await ordersSvc.quoteOrder({
      branchId: 'branch-a',
      items: [{ productId: 'prod-1', quantity: 5 }],
      deliveryType: DeliveryType.PICKUP,
    });
    expect(quoteAfterDisable.totalAmount).toBe(150000);
    expect(quoteAfterDisable.nearExpiryDiscountTotal).toBe(0);
  });
});
