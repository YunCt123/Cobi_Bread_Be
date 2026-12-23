import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import {
  BatchStatus,
  DeliveryType,
  OrderSource,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
  StorageType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { NearExpiryDiscountService } from '../near-expiry-discount/near-expiry-discount.service.js';
import {
  BranchNearExpiryConfigLike,
  resolveNearExpiryBatchPricing,
} from '../near-expiry-discount/near-expiry-pricing.helper.js';
import { calculateQrPaymentExpiresAt } from '../payments/payments.service.js';
import { inferOrderSource } from '../products/product-pricing.helper.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { serializeOrderBigInts } from '../../common/utils/serialize-bigint.util.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { CreatePosOrderDto } from './dto/create-pos-order.dto.js';
import { QuoteOrderDto } from './dto/quote-order.dto.js';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto.js';
import { QueryOrdersDto } from './dto/query-orders.dto.js';
import { AssignOrderBranchDto } from './dto/assign-order-branch.dto.js';
import {
  buildOrderCreatedWebhookPayload,
  buildWebhookItemsFromOrderItems,
  formatVietnamDateTime,
} from './order-notification.helper.js';
import {
  calculateOrderTotalAmount,
  calculateShippingFee,
  resolveOrderBreakdown,
} from './shipping-fee.helper.js';

const ORDER_TRANSACTION_OPTIONS = {
  timeout: 20000,
  maxWait: 10000,
} as const;

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly n8nService: N8nService,
    private readonly realtimeService: RealtimeService,
    @Optional()
    private readonly nearExpiryDiscountService?: NearExpiryDiscountService,
  ) {}

  private async loadBranchNearExpiryConfig(
    tx: Prisma.TransactionClient | PrismaService,
    branch: {
      id: string;
      nearExpiryDiscountEnabled?: boolean | null;
      nearExpiryApplyB2b?: boolean | null;
    },
  ): Promise<BranchNearExpiryConfigLike> {
    if (!branch.nearExpiryDiscountEnabled) {
      return {
        programEnabled: false,
        applyToB2b: Boolean(branch.nearExpiryApplyB2b),
        rules: [],
      };
    }

    const db = tx as any;
    const rules = db?.nearExpiryDiscountRule?.findMany
      ? await db.nearExpiryDiscountRule.findMany({
          where: { branchId: branch.id, isActive: true },
          orderBy: { hoursBeforeExpiry: 'asc' },
          select: {
            hoursBeforeExpiry: true,
            discountPercent: true,
            isActive: true,
          },
        })
      : this.nearExpiryDiscountService
        ? (
            await this.nearExpiryDiscountService.loadBranchPricingConfig(
              branch.id,
              tx,
            )
          ).rules
        : [];

    return {
      programEnabled: true,
      applyToB2b: Boolean(branch.nearExpiryApplyB2b),
      rules,
    };
  }

  private async attachCurrentBranchRemainingQty<
    T extends {
      branchId: string | null;
      items?: Array<{ productId: string; [key: string]: any }>;
    },
  >(orders: T[]): Promise<T[]> {
    const branchIds = Array.from(
      new Set(
        orders
          .map((o) => o.branchId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const productIds = Array.from(
      new Set(
        orders.flatMap((o) => (o.items ?? []).map((it) => it.productId)),
      ),
    );

    const stockMap = new Map<string, number>();

    if (branchIds.length > 0 && productIds.length > 0) {
      const now = new Date();
      const batches = await this.prisma.inventoryBatch.findMany({
        where: {
          branchId: { in: branchIds },
          productId: { in: productIds },
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        select: {
          branchId: true,
          productId: true,
          quantity: true,
        },
      });

      for (const batch of batches) {
        const key = `${batch.branchId}:${batch.productId}`;
        stockMap.set(key, (stockMap.get(key) ?? 0) + batch.quantity);
      }
    }

    return orders.map((order) => ({
      ...order,
      ...(order.items && {
        items: order.items.map((item) => ({
          ...item,
          currentBranchRemainingQty: order.branchId
            ? (stockMap.get(`${order.branchId}:${item.productId}`) ?? 0)
            : 0,
        })),
      }),
    }));
  }

  /**
   * Trừ tồn kho FEFO dùng chung cho cả đơn đặt online (`createOrder`) và đơn bán tại quầy POS (`createPosOrder`).
   * Phải được gọi bên trong `prisma.$transaction`.
   * Áp dụng giảm giá lô cận date theo từng lô FEFO được xuất (phần tràn sang lô thường tính giá gốc).
   */
  private async deductAvailableBatchesFefo(
    tx: Prisma.TransactionClient,
    branchId: string,
    branchName: string,
    items: Array<{ productId: string; quantity: number }>,
    now: Date,
    buyerRole?: Role | null,
    branchPricingConfig?: BranchNearExpiryConfigLike | null,
  ) {
    // Gộp số lượng nếu client gửi trùng productId
    const itemQuantityMap = new Map<string, number>();
    for (const item of items) {
      const currentQty = itemQuantityMap.get(item.productId) || 0;
      itemQuantityMap.set(item.productId, currentQty + item.quantity);
    }

    const orderItemsToCreate: Array<{
      productId: string;
      batchId: string;
      quantity: number;
      unitPrice: number;
      originalUnitPrice: number;
      discountPercent: number;
      nearExpiryDiscountAmount: number;
      discountReason: string | null;
    }> = [];

    const webhookItems: Array<{
      productId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
      storageType: StorageType;
      remainingBranchStock: number;
    }> = [];

    for (const [productId, requestedQuantity] of itemQuantityMap.entries()) {
      const product = await tx.product.findUnique({
        where: { id: productId },
      });

      if (!product || !product.isActive) {
        throw new NotFoundException(
          `Sản phẩm với ID '${productId}' không tồn tại hoặc đã ngừng kinh doanh`,
        );
      }

      const availableBatches = await tx.inventoryBatch.findMany({
        where: {
          branchId,
          productId,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        orderBy: { expiresAt: 'asc' },
      });

      const availableQty = availableBatches.reduce(
        (sum, b) => sum + b.quantity,
        0,
      );

      if (requestedQuantity > availableQty) {
        throw new BadRequestException(
          `Sản phẩm '${product.name}' tại chi nhánh '${branchName}' không đủ tồn kho khả dụng (Yêu cầu: ${requestedQuantity}, Tối đa còn lại: ${availableQty})`,
        );
      }

      let remainingToDeduct = requestedQuantity;
      let productLineTotal = 0;

      for (const batch of availableBatches) {
        if (remainingToDeduct <= 0) break;
        const deductAmount = Math.min(batch.quantity, remainingToDeduct);

        const batchPricing = resolveNearExpiryBatchPricing({
          retailPrice: product.price,
          wholesalePrice: product.wholesalePrice,
          buyerRole,
          branchConfig: branchPricingConfig,
          batchExpiresAt: batch.expiresAt,
          now,
        });

        await tx.inventoryBatch.update({
          where: { id: batch.id },
          data: { quantity: { decrement: deductAmount } },
        });

        orderItemsToCreate.push({
          productId,
          batchId: batch.id,
          quantity: deductAmount,
          unitPrice: batchPricing.unitPrice,
          originalUnitPrice: batchPricing.originalUnitPrice,
          discountPercent: batchPricing.discountPercent,
          nearExpiryDiscountAmount:
            batchPricing.nearExpiryUnitDiscount * deductAmount,
          discountReason: batchPricing.discountReason,
        });

        productLineTotal += deductAmount * batchPricing.unitPrice;
        remainingToDeduct -= deductAmount;
      }

      if (product.quantity > 0) {
        await tx.product.update({
          where: { id: product.id },
          data: {
            quantity: Math.max(0, product.quantity - requestedQuantity),
          },
        });
      }

      webhookItems.push({
        productId,
        name: product.name,
        quantity: requestedQuantity,
        unitPrice:
          requestedQuantity > 0
            ? Math.round(productLineTotal / requestedQuantity)
            : product.price,
        lineTotal: productLineTotal,
        storageType: product.storageType,
        remainingBranchStock: availableQty - requestedQuantity,
      });
    }

    const subtotal = orderItemsToCreate.reduce(
      (sum, it) => sum + it.quantity * it.unitPrice,
      0,
    );
    const originalSubtotal = orderItemsToCreate.reduce(
      (sum, it) => sum + it.quantity * it.originalUnitPrice,
      0,
    );
    const nearExpiryDiscountTotal = orderItemsToCreate.reduce(
      (sum, it) => sum + it.nearExpiryDiscountAmount,
      0,
    );

    return {
      orderItemsToCreate,
      webhookItems,
      subtotal,
      originalSubtotal,
      nearExpiryDiscountTotal,
    };
  }

  /**
   * Tính lại giá giỏ hàng (read-only) theo đúng lô FEFO và cấu hình giảm giá cận date của chi nhánh.
   * Công khai + Optional JWT để nhận diện B2B. Khớp 100% logic với `createOrder` / `createPosOrder`.
   */
  async quoteOrder(dto: QuoteOrderDto, userId?: string | null) {
    const normalizedBranchId = dto.branchId.trim();
    const now = new Date();

    const branch = await this.prisma.branch.findUnique({
      where: { id: normalizedBranchId },
    });
    if (!branch || !branch.isActive) {
      throw new NotFoundException(
        `Chi nhánh với ID '${normalizedBranchId}' không tồn tại hoặc đang ngừng hoạt động`,
      );
    }

    let buyerRole: Role | null = null;
    if (userId && (this.prisma as any).user?.findUnique) {
      const buyer = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true, isActive: true },
      });
      if (buyer && buyer.isActive !== false) {
        buyerRole = buyer.role;
      }
    }

    const branchPricingConfig = await this.loadBranchNearExpiryConfig(
      this.prisma,
      branch,
    );

    const itemQuantityMap = new Map<string, number>();
    for (const item of dto.items) {
      itemQuantityMap.set(
        item.productId,
        (itemQuantityMap.get(item.productId) ?? 0) + item.quantity,
      );
    }

    const quotedLines: Array<{
      productId: string;
      productName: string;
      batchId: string;
      batchCode: string;
      expiresAt: Date;
      quantity: number;
      originalUnitPrice: number;
      unitPrice: number;
      discountPercent: number;
      nearExpiryDiscountAmount: number;
      discountReason: string | null;
      lineTotal: number;
    }> = [];

    for (const [productId, requestedQuantity] of itemQuantityMap.entries()) {
      const product = await this.prisma.product.findUnique({
        where: { id: productId },
      });

      if (!product || !product.isActive) {
        throw new NotFoundException(
          `Sản phẩm với ID '${productId}' không tồn tại hoặc đã ngừng kinh doanh`,
        );
      }

      const availableBatches = await this.prisma.inventoryBatch.findMany({
        where: {
          branchId: normalizedBranchId,
          productId,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        orderBy: { expiresAt: 'asc' },
      });

      const availableQty = availableBatches.reduce(
        (sum, b) => sum + b.quantity,
        0,
      );
      if (requestedQuantity > availableQty) {
        throw new BadRequestException(
          `Sản phẩm '${product.name}' tại chi nhánh '${branch.name}' không đủ tồn kho khả dụng (Yêu cầu: ${requestedQuantity}, Tối đa còn lại: ${availableQty})`,
        );
      }

      let remaining = requestedQuantity;
      for (const batch of availableBatches) {
        if (remaining <= 0) break;
        const qty = Math.min(batch.quantity, remaining);
        const pricing = resolveNearExpiryBatchPricing({
          retailPrice: product.price,
          wholesalePrice: product.wholesalePrice,
          buyerRole,
          branchConfig: branchPricingConfig,
          batchExpiresAt: batch.expiresAt,
          now,
        });

        quotedLines.push({
          productId,
          productName: product.name,
          batchId: batch.id,
          batchCode: batch.batchCode,
          expiresAt: batch.expiresAt,
          quantity: qty,
          originalUnitPrice: pricing.originalUnitPrice,
          unitPrice: pricing.unitPrice,
          discountPercent: pricing.discountPercent,
          nearExpiryDiscountAmount: pricing.nearExpiryUnitDiscount * qty,
          discountReason: pricing.discountReason,
          lineTotal: qty * pricing.unitPrice,
        });
        remaining -= qty;
      }
    }

    const originalSubtotal = quotedLines.reduce(
      (sum, l) => sum + l.quantity * l.originalUnitPrice,
      0,
    );
    const subtotal = quotedLines.reduce((sum, l) => sum + l.lineTotal, 0);
    const nearExpiryDiscountTotal = quotedLines.reduce(
      (sum, l) => sum + l.nearExpiryDiscountAmount,
      0,
    );
    const discountAmount = Math.min(
      Math.max(0, dto.discountAmount ?? 0),
      subtotal,
    );
    const deliveryType = dto.deliveryType ?? DeliveryType.PICKUP;
    const shippingFee = calculateShippingFee(deliveryType);
    const totalAmount = calculateOrderTotalAmount(
      subtotal,
      discountAmount,
      shippingFee,
    );

    return {
      branchId: branch.id,
      source: buyerRole === Role.B2B ? OrderSource.B2B : OrderSource.RETAIL,
      programEnabled: branchPricingConfig.programEnabled,
      applyToB2b: branchPricingConfig.applyToB2b,
      deliveryType,
      items: quotedLines,
      originalSubtotal,
      nearExpiryDiscountTotal,
      subtotal,
      discountAmount,
      shippingFee,
      totalAmount,
      quotedAt: now.toISOString(),
    };
  }

  async createOrder(dto: CreateOrderDto, userId?: string | null) {
    const normalizedBranchId = dto.branchId?.trim();
    if (!normalizedBranchId) {
      throw new BadRequestException('branchId là bắt buộc khi đặt hàng');
    }

    let webhookItems: Array<{
      productId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
      storageType: StorageType;
      remainingBranchStock: number;
    }> = [];

    let subtotal = 0;
    let discountAmount = 0;
    let shippingFee = 0;

    const createdOrder = await this.prisma.$transaction(async (tx) => {
      const now = new Date();

      // 1. Kiểm tra chi nhánh tồn tại và đang hoạt động
      const branch = await tx.branch.findUnique({
        where: { id: normalizedBranchId },
      });
      if (!branch || !branch.isActive) {
        throw new NotFoundException(
          `Chi nhánh với ID '${normalizedBranchId}' không tồn tại hoặc đang ngừng hoạt động`,
        );
      }

      // 1b. Xác định role thực tế của tài khoản đặt hàng từ DB để áp giá sỉ B2B chính xác ở BE
      let buyerRole: Role | null = null;
      if (userId && (tx as any).user?.findUnique) {
        const buyer = await tx.user.findUnique({
          where: { id: userId },
          select: { id: true, role: true, isActive: true },
        });
        if (buyer && buyer.isActive === false) {
          throw new ForbiddenException(
            'Tài khoản của bạn đang bị khóa, không thể đặt hàng',
          );
        }
        buyerRole = buyer?.role ?? null;
      }
      const orderSource =
        buyerRole === Role.B2B ? OrderSource.B2B : OrderSource.RETAIL;

      // 1c. Đơn VIETQR: chi nhánh phải đã bật cấu hình QR ngân hàng, nếu không từ chối rõ ràng
      if (dto.paymentMethod === PaymentMethod.VIETQR) {
        const qrConfig = await tx.branchPaymentConfig.findUnique({
          where: { branchId: normalizedBranchId },
          select: { isEnabled: true },
        });
        if (!qrConfig || !qrConfig.isEnabled) {
          throw new BadRequestException(
            `Chi nhánh '${branch.name}' chưa bật thanh toán QR ngân hàng, vui lòng chọn phương thức khác hoặc chi nhánh khác`,
          );
        }
      }

      // 2. Kiểm tra tồn kho khả dụng (AVAILABLE & chưa hết hạn) tại chi nhánh & trừ FEFO ngay trong transaction
      const branchPricingConfig = await this.loadBranchNearExpiryConfig(
        tx,
        branch,
      );
      const fefoResult = await this.deductAvailableBatchesFefo(
        tx,
        normalizedBranchId,
        branch.name,
        dto.items,
        now,
        buyerRole,
        branchPricingConfig,
      );
      const orderItemsToCreate = fefoResult.orderItemsToCreate;
      webhookItems = fefoResult.webhookItems;
      subtotal = fefoResult.subtotal;

      // 3. Tính discountAmount, shippingFee và totalAmount
      discountAmount = Math.min(
        Math.max(0, dto.discountAmount ?? 0),
        subtotal,
      );
      shippingFee = calculateShippingFee(dto.deliveryType);
      const totalAmount = calculateOrderTotalAmount(
        subtotal,
        discountAmount,
        shippingFee,
      );

      // 5. Tạo mã đơn hàng dạng CB-YYYYMMDD-XXXX
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const orderCode = `CB-${dateStr}-${randomSuffix}`;

      // 6. PaymentStatus: khởi tạo UNPAID cho cả COD và BANK_TRANSFER.
      // Hook tương lai: khi tích hợp webhook ngân hàng (VietQR / Sepay / Casso),
      // endpoint payment webhook sẽ đối chiếu orderCode và chuyển paymentStatus -> PAID.
      const paymentStatus = PaymentStatus.UNPAID;

      // Chính sách hết hạn đơn QR / PAYOS: 2h nếu có bánh tươi, 24h nếu chỉ đông lạnh/khô
      const paymentExpiresAt =
        dto.paymentMethod === PaymentMethod.VIETQR ||
        dto.paymentMethod === PaymentMethod.PAYOS
          ? calculateQrPaymentExpiresAt(
              fefoResult.webhookItems.some(
                (it) => it.storageType === StorageType.FRESH,
              ),
              now,
            )
          : null;

      return tx.order.create({
        data: {
          orderCode,
          userId: userId ?? null,
          branchId: normalizedBranchId,
          source: orderSource,
          paymentExpiresAt,
          status: OrderStatus.PENDING,
          paymentMethod: dto.paymentMethod,
          paymentStatus,
          deliveryType: dto.deliveryType,
          customerEmail: dto.customerEmail.trim(),
          discountAmount,
          shippingFee,
          totalAmount,
          shippingAddress: dto.shippingAddress,
          note: dto.note?.trim() ?? null,
          items: {
            create: orderItemsToCreate,
          },
        },
        include: {
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  nameEn: true,
                  sku: true,
                  price: true,
                  storageType: true,
                },
              },
              batch: {
                select: {
                  id: true,
                  batchCode: true,
                  expiresAt: true,
                },
              },
            },
          },
          branch: {
            select: {
              id: true,
              name: true,
              nameEn: true,
              region: true,
              address: true,
              city: true,
            },
          },
        },
      });
    }, ORDER_TRANSACTION_OPTIONS);

    // Chỉ bắn webhook order-created ngay khi tạo đối với đơn COD / CASH.
    // Đơn BANK_TRANSFER / VIETQR / PAYOS chỉ bắn 1 lần khi paymentStatus chuyển UNPAID -> PAID.
    if (
      createdOrder.paymentMethod !== PaymentMethod.BANK_TRANSFER &&
      createdOrder.paymentMethod !== PaymentMethod.VIETQR &&
      createdOrder.paymentMethod !== PaymentMethod.PAYOS
    ) {
      await this.n8nService.emit(
        'order-created',
        buildOrderCreatedWebhookPayload({
          order: createdOrder,
          items: webhookItems,
          subtotal,
          discountAmount,
          shippingFee,
          fallbackCustomerEmail: dto.customerEmail.trim(),
        }),
      );
    }

    this.realtimeService.emitOrderCreated({
      orderId: createdOrder.id,
      orderCode: createdOrder.orderCode,
      branchId: createdOrder.branchId,
      userId: createdOrder.userId ?? null,
    });

    if (createdOrder.branchId) {
      this.realtimeService.emitInventoryUpdated({
        branchId: createdOrder.branchId,
        productIds: webhookItems.map((it) => it.productId),
        action: 'order_created',
      });
    }

    return serializeOrderBigInts(createdOrder);
  }

  /**
   * Tạo đơn bán hàng tại quầy (POS) cho nhân viên chi nhánh (STAFF):
   * - Gắn cứng branchId của nhân viên và ghi nhận staffId người bán.
   * - Tái dùng logic trừ tồn kho FEFO (`deductAvailableBatchesFefo`) trong transaction.
   * - Hoàn tất ngay (status = DELIVERED, paymentStatus = PAID, deliveryType = PICKUP, shippingFee = 0).
   */
  async createPosOrder(
    dto: CreatePosOrderDto,
    staffUserId: string,
    staffBranchId?: string | null,
  ) {
    if (!staffBranchId) {
      throw new ForbiddenException('Nhân viên chưa được gán vào chi nhánh nào');
    }

    if (dto.branchId && dto.branchId.trim() !== staffBranchId) {
      throw new ForbiddenException(
        'Nhân viên chỉ có quyền tạo đơn bán tại quầy cho chi nhánh của mình',
      );
    }

    let posWebhookItems: Array<{
      productId: string;
      name: string;
      quantity: number;
      unitPrice: number;
      lineTotal: number;
      storageType: StorageType;
      remainingBranchStock: number;
    }> = [];
    let posSubtotal = 0;
    let posDiscountAmount = 0;
    let posShippingFee = 0;

    const createdOrder = await this.prisma.$transaction(async (tx) => {
      const now = new Date();

      const branch = await tx.branch.findUnique({
        where: { id: staffBranchId },
      });
      if (!branch || !branch.isActive) {
        throw new NotFoundException(
          `Chi nhánh với ID '${staffBranchId}' không tồn tại hoặc đang ngừng hoạt động`,
        );
      }

      const branchPricingConfig = await this.loadBranchNearExpiryConfig(
        tx,
        branch,
      );
      const fefoResult = await this.deductAvailableBatchesFefo(
        tx,
        staffBranchId,
        branch.name,
        dto.items,
        now,
        null,
        branchPricingConfig,
      );
      posWebhookItems = fefoResult.webhookItems;

      posSubtotal = fefoResult.subtotal;
      posDiscountAmount = Math.min(
        Math.max(0, dto.discountAmount ?? 0),
        posSubtotal,
      );
      posShippingFee = calculateShippingFee(DeliveryType.PICKUP);
      const totalAmount = calculateOrderTotalAmount(
        posSubtotal,
        posDiscountAmount,
        posShippingFee,
      );

      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const orderCode = `POS-${dateStr}-${randomSuffix}`;

      return tx.order.create({
        data: {
          orderCode,
          userId: null,
          staffId: staffUserId,
          branchId: staffBranchId,
          source: OrderSource.POS,
          status: OrderStatus.DELIVERED,
          paymentMethod: dto.paymentMethod ?? PaymentMethod.CASH,
          paymentStatus: PaymentStatus.PAID,
          paidAt: now,
          deliveryType: DeliveryType.PICKUP,
          customerEmail: null,
          discountAmount: posDiscountAmount,
          shippingFee: posShippingFee,
          totalAmount,
          shippingAddress: {
            type: 'POS',
            recipientName: dto.customerName?.trim() || 'Khách mua tại quầy',
            phone: dto.customerPhone?.trim() || '',
            address: branch.address,
          },
          note: dto.note?.trim() ?? null,
          items: {
            create: fefoResult.orderItemsToCreate,
          },
        },
        include: {
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  nameEn: true,
                  sku: true,
                  price: true,
                  storageType: true,
                },
              },
              batch: {
                select: {
                  id: true,
                  batchCode: true,
                  expiresAt: true,
                },
              },
            },
          },
          branch: {
            select: {
              id: true,
              name: true,
              nameEn: true,
              region: true,
              address: true,
              city: true,
            },
          },
          staff: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      });
    }, ORDER_TRANSACTION_OPTIONS);

    if (
      createdOrder.paymentMethod === PaymentMethod.CASH ||
      createdOrder.paymentStatus === PaymentStatus.PAID
    ) {
      await this.n8nService.emit(
        'order-created',
        buildOrderCreatedWebhookPayload({
          order: createdOrder,
          items: posWebhookItems,
          subtotal: posSubtotal,
          discountAmount: posDiscountAmount,
          shippingFee: posShippingFee,
        }),
      );
    }

    this.realtimeService.emitOrderCreated({
      orderId: createdOrder.id,
      orderCode: createdOrder.orderCode,
      branchId: createdOrder.branchId,
      userId: null,
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: staffBranchId,
      productIds: posWebhookItems.map((it) => it.productId),
      action: 'pos_order_created',
    });

    return this.enrichOrderSummary(createdOrder);
  }

  async getMyOrders(userId: string) {
    const orders = await this.prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: {
            role: true,
          },
        },
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
                price: true,
                images: true,
              },
            },
            batch: {
              select: {
                id: true,
                batchCode: true,
                expiresAt: true,
              },
            },
          },
        },
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            region: true,
            city: true,
          },
        },
      },
    });
    return orders.map((o) => ({
      ...serializeOrderBigInts(o),
      source: inferOrderSource({
        source: (o as any).source,
        staffId: (o as any).staffId,
        userRole: (o as any).user?.role,
      }),
    }));
  }

  private enrichOrderSummary<
    T extends {
      source?: OrderSource | null;
      staffId?: string | null;
      shippingAddress?: unknown;
      user?: {
        fullName?: string | null;
        phone?: string | null;
        role?: Role | null;
      } | null;
      staff?: { id?: string; fullName?: string | null; email?: string | null } | null;
      items?: Array<{
        quantity: number;
        unitPrice?: number;
        originalUnitPrice?: number | null;
        nearExpiryDiscountAmount?: number | null;
        [key: string]: any;
      }>;
    },
  >(order: T) {
    const shipping = (order.shippingAddress ?? {}) as Record<string, unknown>;
    const customerName = String(
      shipping.recipientName ??
        shipping.fullName ??
        shipping.name ??
        order.user?.fullName ??
        '',
    );
    const customerPhone = String(
      shipping.phone ?? shipping.phoneNumber ?? order.user?.phone ?? '',
    );
    const staffName = order.staff?.fullName ?? null;
    const source = inferOrderSource({
      source: order.source,
      staffId: order.staffId,
      userRole: order.user?.role,
    });

    const items = (order.items ?? []).map((item) => ({
      ...item,
      lineTotal: item.quantity * (item.unitPrice ?? 0),
    }));
    const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);
    const originalSubtotal = items.reduce(
      (sum, it) =>
        sum + it.quantity * (it.originalUnitPrice ?? it.unitPrice ?? 0),
      0,
    );
    const nearExpiryDiscountTotal = items.reduce(
      (sum, it) => sum + (it.nearExpiryDiscountAmount ?? 0),
      0,
    );
    const totalItems = items.reduce((sum, it) => sum + it.quantity, 0);

    return {
      ...serializeOrderBigInts(order as any),
      source,
      customerName,
      customerPhone,
      staffName,
      originalSubtotal,
      nearExpiryDiscountTotal,
      subtotal,
      totalItems,
      ...(order.items && { items }),
    };
  }

  async findAll(
    query: QueryOrdersDto,
    userRole: Role,
    userBranchId?: string | null,
    _userId?: string | null,
  ) {
    const baseWhere: Prisma.OrderWhereInput = {};

    if (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) {
      if (!userBranchId) {
        throw new ForbiddenException(
          userRole === Role.STAFF
            ? 'Nhân viên chưa được gán chi nhánh'
            : 'Quản lý chưa được gán chi nhánh',
        );
      }
      if (
        userRole === Role.STAFF &&
        query.branchId &&
        query.branchId !== userBranchId
      ) {
        throw new ForbiddenException(
          'Nhân viên chỉ có quyền xem đơn hàng thuộc chi nhánh của mình',
        );
      }
      // BẮT BUỘC lọc cứng đúng chi nhánh của quản lý / nhân viên
      baseWhere.branchId = userBranchId;
    } else if (query.unassignedOnly) {
      baseWhere.branchId = null;
    } else if (
      query.branchId &&
      query.branchId.trim() !== '' &&
      query.branchId.trim().toLowerCase() !== 'all'
    ) {
      baseWhere.branchId = query.branchId.trim();
    }

    // Mặc định ẩn các đơn đã hủy đã lưu trữ (archivedAt != null), chỉ hiện khi includeArchived=true
    if (query.includeArchived !== true) {
      baseWhere.archivedAt = null;
    }

    const where: Prisma.OrderWhereInput = { ...baseWhere };

    // ADMIN, BRANCH_MANAGER & STAFF (trong phạm vi chi nhánh) có thể lọc theo staffId hoặc posOnly
    if (
      userRole === Role.ADMIN ||
      userRole === Role.BRANCH_MANAGER ||
      userRole === Role.STAFF
    ) {
      if (query.staffId?.trim()) {
        where.staffId = query.staffId.trim();
      } else if (query.posOnly) {
        where.staffId = { not: null };
      }
    }

    const statusGroups: Record<string, OrderStatus[]> = {
      PENDING_GROUP: [OrderStatus.PENDING, OrderStatus.PAID],
      PREPARING_GROUP: [OrderStatus.CONFIRMED, OrderStatus.PROCESSING],
      SHIPPING_GROUP: [OrderStatus.SHIPPING],
      COMPLETED_GROUP: [OrderStatus.DELIVERED],
      CANCELLED_GROUP: [OrderStatus.CANCELLED],
    };
    if (query.status) {
      where.status = query.status;
    } else if (query.statusGroup && statusGroups[query.statusGroup]) {
      where.status = { in: statusGroups[query.statusGroup] };
    }

    if (query.source) {
      where.source = query.source;
    }

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { orderCode: { contains: search, mode: 'insensitive' } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
        {
          shippingAddress: {
            path: ['recipientName'],
            string_contains: search,
          },
        },
        {
          shippingAddress: {
            path: ['phone'],
            string_contains: search,
          },
        },
      ];
    }

    const isPaginated = query.page !== undefined || query.limit !== undefined;
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 10));

    const [total, orders] = await Promise.all([
      isPaginated ? this.prisma.order.count({ where }) : Promise.resolve(0),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...(isPaginated ? { skip: (page - 1) * limit, take: limit } : {}),
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
                price: true,
                storageType: true,
                netWeightG: true,
              },
            },
            batch: {
              select: {
                id: true,
                batchCode: true,
                manufacturedAt: true,
                expiresAt: true,
              },
            },
          },
        },
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            region: true,
            city: true,
            address: true,
            phone: true,
          },
        },
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            role: true,
          },
        },
        staff: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
      }),
    ]);

    const withStock = await this.attachCurrentBranchRemainingQty(orders);
    const data = withStock.map((o) => this.enrichOrderSummary(o));

    if (!isPaginated) {
      return data;
    }

    const [statusGroupRows, sourceGroupRows, pendingRows] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.order.groupBy({
        by: ['source'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.order.findMany({
        where: { ...baseWhere, status: OrderStatus.PENDING },
        select: { id: true, orderCode: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);
    const countOf = (status: OrderStatus) =>
      statusGroupRows.find((g) => g.status === status)?._count._all ?? 0;
    const countOfSource = (src: OrderSource) =>
      sourceGroupRows.find((g) => g.source === src)?._count._all ?? 0;

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        statusCounts: {
          ALL: statusGroupRows.reduce((sum, g) => sum + g._count._all, 0),
          PENDING_GROUP:
            countOf(OrderStatus.PENDING) + countOf(OrderStatus.PAID),
          PREPARING_GROUP:
            countOf(OrderStatus.CONFIRMED) + countOf(OrderStatus.PROCESSING),
          SHIPPING_GROUP: countOf(OrderStatus.SHIPPING),
          COMPLETED_GROUP: countOf(OrderStatus.DELIVERED),
          CANCELLED_GROUP: countOf(OrderStatus.CANCELLED),
        },
        sourceCounts: {
          ALL: sourceGroupRows.reduce((sum, g) => sum + g._count._all, 0),
          RETAIL: countOfSource(OrderSource.RETAIL),
          POS: countOfSource(OrderSource.POS),
          B2B: countOfSource(OrderSource.B2B),
        },
        pendingOrders: pendingRows,
      },
    };
  }

  async findOne(
    id: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            role: true,
          },
        },
        staff: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    if (
      (userRole === Role.CUSTOMER || userRole === Role.B2B) &&
      order.userId !== userId
    ) {
      throw new ForbiddenException('Không có quyền xem đơn hàng này');
    }

    if (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) {
      if (!userBranchId || order.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xem đơn hàng thuộc chi nhánh của mình',
        );
      }
    }

    if (
      userRole === Role.ADMIN ||
      userRole === Role.BRANCH_MANAGER ||
      userRole === Role.STAFF
    ) {
      const [enrichedStock] = await this.attachCurrentBranchRemainingQty([
        order,
      ]);
      return this.enrichOrderSummary(enrichedStock);
    }

    return this.enrichOrderSummary(order);
  }

  async getPackingSlip(
    id: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order: any = await this.findOne(id, userRole, userId, userBranchId);
    const createdAtDate =
      order.createdAt instanceof Date
        ? order.createdAt
        : new Date(order.createdAt ?? Date.now());

    return {
      orderId: order.id,
      orderCode: order.orderCode,
      createdAt: createdAtDate.toISOString(),
      createdAtFormatted: formatVietnamDateTime(createdAtDate),
      status: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      paidAt: order.paidAt ?? null,
      paymentReference: order.paymentReference ?? null,
      deliveryType: order.deliveryType,
      branch: order.branch
        ? {
            id: order.branch.id,
            name: order.branch.name,
            nameEn: order.branch.nameEn ?? null,
            region: order.branch.region ?? null,
            address: order.branch.address ?? null,
            phone: order.branch.phone ?? null,
          }
        : null,
      customer: {
        name: order.customerName,
        phone: order.customerPhone,
        email: order.customerEmail ?? order.user?.email ?? null,
      },
      shippingAddress: order.shippingAddress,
      items: (order.items ?? []).map((item: any) => ({
        id: item.id,
        productId: item.productId,
        sku: item.product?.sku ?? null,
        name: item.product?.name ?? null,
        nameEn: item.product?.nameEn ?? null,
        storageType: item.product?.storageType ?? null,
        netWeightG: item.product?.netWeightG ?? null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal,
        batchId: item.batchId ?? null,
        batchCode: item.batch?.batchCode ?? null,
        manufacturedAt: item.batch?.manufacturedAt ?? null,
        expiresAt: item.batch?.expiresAt ?? null,
        currentBranchRemainingQty: item.currentBranchRemainingQty ?? 0,
      })),
      totalItems: order.totalItems,
      subtotal: order.subtotal,
      discountAmount: order.discountAmount ?? 0,
      shippingFee: order.shippingFee ?? 0,
      totalAmount: order.totalAmount,
      note: order.note ?? null,
    };
  }

  async assignBranch(
    id: string,
    dto: AssignOrderBranchDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId = dto.branchId?.trim();

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      if (targetBranchId && targetBranchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có thể nhận/gán đơn hàng cho chi nhánh của mình',
        );
      }
      targetBranchId = userBranchId;
    }

    if (!targetBranchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }

    const [order, branch] = await Promise.all([
      this.prisma.order.findUnique({ where: { id } }),
      this.prisma.branch.findUnique({ where: { id: targetBranchId } }),
    ]);

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
      );
    }

    if (
      userRole === Role.BRANCH_MANAGER &&
      order.branchId !== null &&
      order.branchId !== userBranchId
    ) {
      throw new ForbiddenException(
        'Đơn hàng đã được gán cho chi nhánh khác',
      );
    }

    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.DELIVERED
    ) {
      throw new BadRequestException(
        `Không thể gán chi nhánh cho đơn hàng đang ở trạng thái ${order.status}`,
      );
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        branchId: targetBranchId,
      },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
      },
    });

    this.realtimeService.emitOrderUpdated({
      orderId: updated.id,
      orderCode: updated.orderCode,
      status: updated.status,
      branchId: updated.branchId,
      userId: updated.userId ?? null,
      action: 'branch_assigned',
    });

    return serializeOrderBigInts(updated);
  }

  async updateStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    // Kiểm tra quyền hạn
    if (userRole === Role.CUSTOMER || userRole === Role.B2B) {
      if (order.userId !== userId) {
        throw new ForbiddenException(
          'Bạn không có quyền thao tác trên đơn hàng này',
        );
      }
      if (dto.status !== OrderStatus.CANCELLED) {
        throw new ForbiddenException('Khách hàng chỉ có quyền yêu cầu hủy đơn');
      }
      if (order.status !== OrderStatus.PENDING) {
        throw new BadRequestException(
          `Chỉ có thể hủy đơn khi đang ở trạng thái PENDING (Trạng thái hiện tại: ${order.status})`,
        );
      }
    } else if (userRole === Role.STAFF) {
      if (!userBranchId || order.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền thao tác đơn hàng thuộc chi nhánh của mình',
        );
      }
    } else if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      if (order.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền quản lý đơn hàng thuộc chi nhánh của mình',
        );
      }
    }

    const effectiveBranchId = order.branchId;

    const isPendingBefore =
      order.status === OrderStatus.PENDING || order.status === OrderStatus.PAID;
    const isConfirming =
      isPendingBefore &&
      dto.status !== OrderStatus.PENDING &&
      dto.status !== OrderStatus.PAID &&
      dto.status !== OrderStatus.CANCELLED;

    const isCancelling =
      dto.status === OrderStatus.CANCELLED &&
      order.status !== OrderStatus.CANCELLED;

    const isManualBankTransferPaidConfirm =
      (userRole === Role.ADMIN || userRole === Role.BRANCH_MANAGER) &&
      (order.paymentMethod === PaymentMethod.BANK_TRANSFER ||
        order.paymentMethod === PaymentMethod.VIETQR ||
        order.paymentMethod === PaymentMethod.PAYOS) &&
      order.status !== OrderStatus.CANCELLED &&
      (dto.status === OrderStatus.PAID ||
        dto.paymentStatus === PaymentStatus.PAID);

    let transitionedBankTransferToPaid = false;

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const now = new Date();

      // 1. Với đơn cũ chưa trừ lô ở bước đặt hàng (batchId == null), trừ FEFO khi xác nhận đơn
      if (isConfirming) {
        for (const item of order.items) {
          if (item.batchId !== null) {
            continue;
          }

          const product = await tx.product.findUnique({
            where: { id: item.productId },
          });

          if (!product) {
            throw new NotFoundException(
              `Không tìm thấy sản phẩm với ID '${item.productId}'`,
            );
          }

          let deductedViaBatches = false;

          if (effectiveBranchId) {
            const availableBatches = await tx.inventoryBatch.findMany({
              where: {
                branchId: effectiveBranchId,
                productId: item.productId,
                status: BatchStatus.AVAILABLE,
                quantity: { gt: 0 },
                expiresAt: { gt: now },
              },
              orderBy: { expiresAt: 'asc' },
            });

            const totalBatchQty = availableBatches.reduce(
              (sum, b) => sum + b.quantity,
              0,
            );

            if (totalBatchQty >= item.quantity) {
              deductedViaBatches = true;
              let remaining = item.quantity;

              for (let i = 0; i < availableBatches.length; i++) {
                if (remaining <= 0) break;
                const batch = availableBatches[i];
                const deductAmount = Math.min(batch.quantity, remaining);

                await tx.inventoryBatch.update({
                  where: { id: batch.id },
                  data: { quantity: { decrement: deductAmount } },
                });

                if (i === 0) {
                  await tx.orderItem.update({
                    where: { id: item.id },
                    data: {
                      batchId: batch.id,
                      quantity: deductAmount,
                    },
                  });
                } else {
                  await tx.orderItem.create({
                    data: {
                      orderId: order.id,
                      productId: item.productId,
                      batchId: batch.id,
                      quantity: deductAmount,
                      unitPrice: item.unitPrice,
                    },
                  });
                }

                remaining -= deductAmount;
              }

              if (product.quantity > 0) {
                await tx.product.update({
                  where: { id: product.id },
                  data: {
                    quantity: Math.max(0, product.quantity - item.quantity),
                  },
                });
              }
            }
          }

          if (!deductedViaBatches) {
            if (product.quantity < item.quantity) {
              throw new BadRequestException(
                `Sản phẩm '${product.name}' không đủ số lượng tồn kho để xác nhận đơn (Yêu cầu: ${item.quantity}, Tồn kho hiện tại: ${product.quantity})`,
              );
            }

            await tx.product.update({
              where: { id: product.id },
              data: {
                quantity: { decrement: item.quantity },
              },
            });
          }
        }
      }

      // 2. Khi hủy đơn -> hoàn lại tồn kho cho các item đã trừ batch (hoặc đơn đã xác nhận trước đó)
      if (isCancelling) {
        for (const item of order.items) {
          if (item.batchId) {
            await tx.inventoryBatch.update({
              where: { id: item.batchId },
              data: {
                quantity: { increment: item.quantity },
              },
            });
            await tx.product.update({
              where: { id: item.productId },
              data: {
                quantity: { increment: item.quantity },
              },
            });
          } else if (!isPendingBefore) {
            await tx.product.update({
              where: { id: item.productId },
              data: {
                quantity: { increment: item.quantity },
              },
            });
          }
        }
      }

      // 3. Xử lý PaymentStatus tương ứng
      let paymentStatus = order.paymentStatus;
      let paidAtUpdate: Date | undefined;

      if (isManualBankTransferPaidConfirm) {
        // Kiểm tra & chuyển trạng thái UNPAID -> PAID nguyên tử trong transaction để chống bắn webhook trùng khi xác nhận 2 lần đồng thời
        if (order.paymentStatus === PaymentStatus.UNPAID) {
          const claim = await tx.order.updateMany({
            where: {
              id,
              paymentStatus: PaymentStatus.UNPAID,
              status: { not: OrderStatus.CANCELLED },
            },
            data: {
              status: dto.status,
              paymentStatus: PaymentStatus.PAID,
              paidAt: order.paidAt ?? now,
              confirmedById: userId,
            },
          });

          if (claim.count > 0) {
            transitionedBankTransferToPaid = true;
            paymentStatus = PaymentStatus.PAID;
            paidAtUpdate = order.paidAt ?? now;
          }
        }
      } else if (
        dto.status === OrderStatus.DELIVERED &&
        order.paymentMethod === PaymentMethod.COD
      ) {
        paymentStatus = PaymentStatus.PAID;
        paidAtUpdate = order.paidAt ?? now;
      } else if (
        dto.status === OrderStatus.CANCELLED &&
        order.paymentStatus === PaymentStatus.PAID
      ) {
        paymentStatus = PaymentStatus.REFUNDED;
      }

      return tx.order.update({
        where: { id },
        data: {
          status: dto.status,
          paymentStatus,
          ...(isCancelling ? { previousStatus: order.status } : {}),
          ...(paidAtUpdate ? { paidAt: paidAtUpdate } : {}),
        },
        include: {
          items: {
            include: {
              product: true,
              batch: true,
            },
          },
          branch: true,
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
            },
          },
          staff: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      });
    }, ORDER_TRANSACTION_OPTIONS);

    const updatedRecord = updatedOrder as typeof updatedOrder & {
      branch?: {
        id: string;
        name: string;
        region?: string | null;
        address?: string | null;
      } | null;
      user?: {
        id: string;
        fullName?: string | null;
        email?: string | null;
        phone?: string | null;
      } | null;
    };
    const breakdown = resolveOrderBreakdown(updatedOrder);

    const isCancellingUnpaidBankTransfer =
      (updatedOrder.paymentMethod === PaymentMethod.BANK_TRANSFER ||
        updatedOrder.paymentMethod === PaymentMethod.VIETQR ||
        updatedOrder.paymentMethod === PaymentMethod.PAYOS) &&
      order.paymentStatus === PaymentStatus.UNPAID &&
      updatedOrder.status === OrderStatus.CANCELLED;

    // Đơn BANK_TRANSFER chuyển UNPAID -> PAID thủ công bởi admin/manager -> bắn order-created đúng 1 lần
    if (transitionedBankTransferToPaid) {
      const stockMap = new Map<string, number>();
      const itemProductIds = Array.from(
        new Set((updatedOrder.items ?? []).map((it) => it.productId)),
      );
      if (updatedOrder.branchId && itemProductIds.length > 0) {
        const batches = await this.prisma.inventoryBatch.findMany({
          where: {
            branchId: updatedOrder.branchId,
            productId: { in: itemProductIds },
            status: BatchStatus.AVAILABLE,
            quantity: { gt: 0 },
            expiresAt: { gt: new Date() },
          },
          select: { productId: true, quantity: true },
        });
        for (const batch of batches) {
          stockMap.set(
            batch.productId,
            (stockMap.get(batch.productId) ?? 0) + batch.quantity,
          );
        }
      }

      const webhookItems = buildWebhookItemsFromOrderItems(
        updatedOrder.items ?? [],
        stockMap,
      );

      await this.n8nService.emit(
        'order-created',
        buildOrderCreatedWebhookPayload({
          order: {
            ...updatedOrder,
            branch: updatedRecord.branch ?? null,
            user: updatedRecord.user ?? null,
          },
          items: webhookItems,
          subtotal: breakdown.subtotal,
          discountAmount: breakdown.discountAmount,
          shippingFee: breakdown.shippingFee,
        }),
      );
    }

    // Đơn BANK_TRANSFER bị hủy khi chưa thanh toán -> không bắn bất kỳ thông báo nào
    if (!isCancellingUnpaidBankTransfer) {
      await this.n8nService.emit('order-status', {
        event: 'order-status',
        orderId: updatedOrder.id,
        orderCode: updatedOrder.orderCode,
        previousStatus: order.status,
        status: updatedOrder.status,
        paymentStatus: updatedOrder.paymentStatus,
        subtotal: breakdown.subtotal,
        discountAmount: breakdown.discountAmount,
        shippingFee: breakdown.shippingFee,
        totalAmount: updatedOrder.totalAmount,
        customerEmail: updatedOrder.customerEmail ?? null,
        shippingAddress: updatedOrder.shippingAddress,
        customer: updatedRecord.user ?? null,
        branch: updatedRecord.branch ?? null,
        updatedAt: updatedOrder.updatedAt,
      });
    }

    this.realtimeService.emitOrderUpdated({
      orderId: updatedOrder.id,
      orderCode: updatedOrder.orderCode,
      status: updatedOrder.status,
      branchId: updatedOrder.branchId,
      userId: updatedOrder.userId ?? null,
      action: 'status_updated',
    });

    const restoredStockOnCancel =
      isCancelling &&
      order.items.some((item) => item.batchId !== null || !isPendingBefore);
    const deductedStockOnConfirm =
      isConfirming && order.items.some((item) => item.batchId === null);

    if (
      updatedOrder.branchId &&
      (restoredStockOnCancel || deductedStockOnConfirm)
    ) {
      this.realtimeService.emitInventoryUpdated({
        branchId: updatedOrder.branchId,
        productIds: Array.from(new Set(order.items.map((it) => it.productId))),
        action: restoredStockOnCancel
          ? 'order_cancelled_restored'
          : 'order_confirmed_deducted',
      });
    }

    if (
      userRole === Role.ADMIN ||
      userRole === Role.BRANCH_MANAGER ||
      userRole === Role.STAFF
    ) {
      const [enriched] = await this.attachCurrentBranchRemainingQty([
        updatedOrder,
      ]);
      return this.enrichOrderSummary(enriched);
    }

    return this.enrichOrderSummary(updatedOrder);
  }

  private async findCancelledOrderInScopeOrThrow(
    id: string,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    if (userRole === Role.CUSTOMER || userRole === Role.B2B) {
      throw new ForbiddenException(
        'Bạn không có quyền thao tác với đơn hàng đã hủy',
      );
    }

    if (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) {
      if (!userBranchId) {
        throw new ForbiddenException(
          userRole === Role.STAFF
            ? 'Nhân viên chưa được gán chi nhánh'
            : 'Quản lý chưa được gán chi nhánh',
        );
      }
    }

    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            role: true,
            isActive: true,
          },
        },
        staff: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (
      (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) &&
      order.branchId !== userBranchId
    ) {
      // Trả 404 thống nhất khi đơn thuộc chi nhánh khác để không lộ dữ liệu chi nhánh khác
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    if (order.status !== OrderStatus.CANCELLED) {
      throw new BadRequestException(
        `Chỉ có thể thao tác trên đơn hàng ở trạng thái CANCELLED (Trạng thái hiện tại: ${order.status})`,
      );
    }

    return order;
  }

  /**
   * Mục C1: Khôi phục đơn CANCELLED về previousStatus (hoặc PENDING), kiểm tra & trừ lại tồn kho FEFO trong transaction.
   * Thiếu kho -> 409 Conflict (rollback toàn bộ, không âm kho, không khôi phục một phần).
   * Restore đơn REFUNDED hoặc VietQR hết hạn -> reset paymentStatus = UNPAID và cấp lại paymentExpiresAt mới nếu VietQR.
   */
  async restoreOrder(
    id: string,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const order = await this.findCancelledOrderInScopeOrThrow(
      id,
      userRole,
      userBranchId,
    );

    if (!order.branchId) {
      throw new BadRequestException(
        'Đơn hàng không gắn chi nhánh nên không thể kiểm tra tồn kho để khôi phục',
      );
    }

    if (!order.items || order.items.length === 0) {
      throw new BadRequestException(
        'Đơn hàng không có sản phẩm nào để khôi phục',
      );
    }

    const now = new Date();
    const isExpiredVietQr =
      (order.paymentMethod === PaymentMethod.VIETQR ||
        order.paymentMethod === PaymentMethod.PAYOS) &&
      (!order.paymentExpiresAt ||
        new Date(order.paymentExpiresAt).getTime() <= now.getTime());

    const shouldResetPaymentToUnpaid =
      order.paymentStatus === PaymentStatus.REFUNDED || isExpiredVietQr;

    const hasFreshItems = order.items.some(
      (it) => it.product?.storageType === StorageType.FRESH,
    );

    const nextPaymentStatus = shouldResetPaymentToUnpaid
      ? PaymentStatus.UNPAID
      : order.paymentStatus;

    const nextPaymentExpiresAt =
      (order.paymentMethod === PaymentMethod.VIETQR ||
        order.paymentMethod === PaymentMethod.PAYOS) &&
      shouldResetPaymentToUnpaid
        ? calculateQrPaymentExpiresAt(hasFreshItems, now)
        : order.paymentExpiresAt;

    let restoredStatus: OrderStatus =
      order.previousStatus && order.previousStatus !== OrderStatus.CANCELLED
        ? order.previousStatus
        : OrderStatus.PENDING;

    if (
      restoredStatus === OrderStatus.PAID &&
      nextPaymentStatus !== PaymentStatus.PAID
    ) {
      restoredStatus = OrderStatus.PENDING;
    }

    const restoredOrder = await this.prisma.$transaction(async (tx) => {
      // Atomic claim chống restore 2 lần song song / liên tiếp -> lần 2 báo 400
      const claim = await tx.order.updateMany({
        where: {
          id: order.id,
          status: OrderStatus.CANCELLED,
        },
        data: {
          status: restoredStatus,
          previousStatus: null,
          archivedAt: null,
          paymentStatus: nextPaymentStatus,
          paymentExpiresAt: nextPaymentExpiresAt,
        },
      });

      if (claim.count === 0) {
        throw new BadRequestException(
          'Đơn hàng này không còn ở trạng thái CANCELLED (có thể đã được khôi phục trước đó)',
        );
      }

      const branch = await tx.branch.findUnique({
        where: { id: order.branchId! },
      });
      if (!branch || !branch.isActive) {
        throw new BadRequestException(
          'Chi nhánh của đơn hàng đã ngừng hoạt động, không thể khôi phục',
        );
      }

      // Gom số lượng và giữ đơn giá đã khóa trên đơn cũ theo từng productId
      const groupedItems = new Map<
        string,
        {
          quantity: number;
          unitPrice: number;
          originalUnitPrice: number;
          discountPercent: number;
          discountReason: string | null;
        }
      >();

      for (const item of order.items) {
        const existing = groupedItems.get(item.productId);
        if (existing) {
          existing.quantity += item.quantity;
        } else {
          groupedItems.set(item.productId, {
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            originalUnitPrice: item.originalUnitPrice ?? item.unitPrice,
            discountPercent: item.discountPercent ?? 0,
            discountReason: item.discountReason ?? null,
          });
        }
      }

      const restoredItemsToCreate: Array<{
        orderId: string;
        productId: string;
        batchId: string;
        quantity: number;
        unitPrice: number;
        originalUnitPrice: number;
        discountPercent: number;
        nearExpiryDiscountAmount: number;
        discountReason: string | null;
      }> = [];

      for (const [productId, meta] of groupedItems.entries()) {
        const product = await tx.product.findUnique({
          where: { id: productId },
        });
        if (!product || !product.isActive) {
          throw new ConflictException(
            `Sản phẩm '${product?.name ?? productId}' không tồn tại hoặc đã ngừng kinh doanh, không thể khôi phục đơn`,
          );
        }

        const availableBatches = await tx.inventoryBatch.findMany({
          where: {
            branchId: order.branchId!,
            productId,
            status: BatchStatus.AVAILABLE,
            quantity: { gt: 0 },
            expiresAt: { gt: now },
          },
          orderBy: { expiresAt: 'asc' },
        });

        const availableQty = availableBatches.reduce(
          (sum, b) => sum + b.quantity,
          0,
        );

        if (meta.quantity > availableQty) {
          throw new ConflictException(
            `Không đủ tồn kho để khôi phục sản phẩm '${product.name}' tại chi nhánh '${branch.name}' (Yêu cầu: ${meta.quantity}, Còn lại: ${availableQty})`,
          );
        }

        let remaining = meta.quantity;
        for (const batch of availableBatches) {
          if (remaining <= 0) break;
          const deductAmount = Math.min(batch.quantity, remaining);

          await tx.inventoryBatch.update({
            where: { id: batch.id },
            data: { quantity: { decrement: deductAmount } },
          });

          const unitDiscount = Math.max(0, meta.originalUnitPrice - meta.unitPrice);
          restoredItemsToCreate.push({
            orderId: order.id,
            productId,
            batchId: batch.id,
            quantity: deductAmount,
            unitPrice: meta.unitPrice,
            originalUnitPrice: meta.originalUnitPrice,
            discountPercent: meta.discountPercent,
            nearExpiryDiscountAmount: unitDiscount * deductAmount,
            discountReason: meta.discountReason,
          });

          remaining -= deductAmount;
        }

        if (product.quantity > 0) {
          await tx.product.update({
            where: { id: product.id },
            data: {
              quantity: Math.max(0, product.quantity - meta.quantity),
            },
          });
        }
      }

      await tx.orderItem.deleteMany({
        where: { orderId: order.id },
      });
      await tx.orderItem.createMany({
        data: restoredItemsToCreate,
      });

      return tx.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          items: {
            include: {
              product: true,
              batch: true,
            },
          },
          branch: true,
          user: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phone: true,
              role: true,
            },
          },
          staff: {
            select: {
              id: true,
              email: true,
              fullName: true,
            },
          },
        },
      });
    }, ORDER_TRANSACTION_OPTIONS);

    this.realtimeService.emitOrderUpdated({
      orderId: restoredOrder.id,
      orderCode: restoredOrder.orderCode,
      status: restoredOrder.status,
      paymentStatus: restoredOrder.paymentStatus,
      branchId: restoredOrder.branchId,
      userId: restoredOrder.userId ?? null,
      action: 'restored',
    });

    if (restoredOrder.branchId) {
      this.realtimeService.emitInventoryUpdated({
        branchId: restoredOrder.branchId,
        productIds: Array.from(
          new Set(restoredOrder.items.map((it) => it.productId)),
        ),
        action: 'order_restored_deducted',
      });
    }

    const [enrichedStock] = await this.attachCurrentBranchRemainingQty([
      restoredOrder,
    ]);
    return this.enrichOrderSummary(enrichedStock);
  }

  /**
   * Mục C2: Tạo đơn mới (status = PENDING) từ đơn CANCELLED:
   * - Giữ nguyên đơn gốc CANCELLED, lưu liên kết `recreatedFromOrderId`.
   * - Tính lại giá hiện tại (gồm giảm cận date Mục B và giá sỉ B2B nếu áp dụng).
   * - Đơn POS giữ source = POS, paymentMethod = CASH (hoặc phương thức POS gốc), không bắt buộc email.
   */
  async recreateOrder(
    id: string,
    userRole: Role,
    actorUserId: string,
    userBranchId?: string | null,
  ) {
    const origin = await this.findCancelledOrderInScopeOrThrow(
      id,
      userRole,
      userBranchId,
    );

    if (!origin.branchId) {
      throw new BadRequestException(
        'Đơn hàng gốc chưa có chi nhánh nên không thể tạo lại đơn mới',
      );
    }

    if (!origin.items || origin.items.length === 0) {
      throw new BadRequestException(
        'Đơn hàng gốc không có sản phẩm nào để tạo lại',
      );
    }

    const originSource = inferOrderSource({
      source: origin.source,
      staffId: origin.staffId,
      userRole: origin.user?.role,
    });
    const isPosOrigin = originSource === OrderSource.POS;

    const recreated = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const branch = await tx.branch.findUnique({
        where: { id: origin.branchId! },
      });
      if (!branch || !branch.isActive) {
        throw new BadRequestException(
          'Chi nhánh của đơn gốc đã ngừng hoạt động, không thể tạo lại đơn',
        );
      }

      const buyerRole =
        !isPosOrigin && origin.user?.role ? origin.user.role : null;

      if (
        !isPosOrigin &&
        origin.paymentMethod === PaymentMethod.VIETQR
      ) {
        const qrConfig = await tx.branchPaymentConfig.findUnique({
          where: { branchId: branch.id },
          select: { isEnabled: true },
        });
        if (!qrConfig || !qrConfig.isEnabled) {
          throw new BadRequestException(
            `Chi nhánh '${branch.name}' hiện chưa bật thanh toán QR ngân hàng`,
          );
        }
      }

      const branchPricingConfig = await this.loadBranchNearExpiryConfig(
        tx,
        branch,
      );

      const fefoResult = await this.deductAvailableBatchesFefo(
        tx,
        branch.id,
        branch.name,
        origin.items.map((it) => ({
          productId: it.productId,
          quantity: it.quantity,
        })),
        now,
        buyerRole,
        branchPricingConfig,
      );

      const deliveryType = isPosOrigin
        ? DeliveryType.PICKUP
        : origin.deliveryType;
      const paymentMethod = isPosOrigin
        ? origin.paymentMethod === PaymentMethod.BANK_TRANSFER
          ? PaymentMethod.BANK_TRANSFER
          : PaymentMethod.CASH
        : origin.paymentMethod;
      const shippingFee = calculateShippingFee(deliveryType);
      const totalAmount = calculateOrderTotalAmount(
        fefoResult.subtotal,
        0,
        shippingFee,
      );

      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const orderCode = `${isPosOrigin ? 'POS' : 'CB'}-${dateStr}-${randomSuffix}`;

      const paymentExpiresAt =
        !isPosOrigin &&
        (paymentMethod === PaymentMethod.VIETQR ||
          paymentMethod === PaymentMethod.PAYOS)
          ? calculateQrPaymentExpiresAt(
              fefoResult.webhookItems.some(
                (it) => it.storageType === StorageType.FRESH,
              ),
              now,
            )
          : null;

      return tx.order.create({
        data: {
          orderCode,
          userId: isPosOrigin ? null : origin.userId,
          staffId: isPosOrigin ? (origin.staffId ?? actorUserId) : null,
          branchId: branch.id,
          source: originSource,
          status: OrderStatus.PENDING,
          recreatedFromOrderId: origin.id,
          paymentMethod,
          paymentStatus: PaymentStatus.UNPAID,
          paymentExpiresAt,
          deliveryType,
          customerEmail: isPosOrigin ? null : (origin.customerEmail ?? null),
          discountAmount: 0,
          shippingFee,
          totalAmount,
          shippingAddress: origin.shippingAddress as Prisma.InputJsonValue,
          note: origin.note ?? null,
          items: {
            create: fefoResult.orderItemsToCreate,
          },
        },
        include: {
          items: {
            include: {
              product: true,
              batch: true,
            },
          },
          branch: true,
          user: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phone: true,
              role: true,
            },
          },
          staff: {
            select: {
              id: true,
              email: true,
              fullName: true,
            },
          },
        },
      });
    }, ORDER_TRANSACTION_OPTIONS);

    this.realtimeService.emitOrderCreated({
      orderId: recreated.id,
      orderCode: recreated.orderCode,
      branchId: recreated.branchId,
      userId: recreated.userId ?? null,
    });

    if (recreated.branchId) {
      this.realtimeService.emitInventoryUpdated({
        branchId: recreated.branchId,
        productIds: Array.from(
          new Set(recreated.items.map((it) => it.productId)),
        ),
        action: 'order_recreated_deducted',
      });
    }

    const [enrichedStock] = await this.attachCurrentBranchRemainingQty([
      recreated,
    ]);
    return this.enrichOrderSummary(enrichedStock);
  }

  /**
   * Mục C3: Lưu trữ đơn CANCELLED để ẩn khỏi danh sách mặc định (chỉ hiện lại khi includeArchived=true).
   */
  async archiveOrder(
    id: string,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const order = await this.findCancelledOrderInScopeOrThrow(
      id,
      userRole,
      userBranchId,
    );

    const archived = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        archivedAt: order.archivedAt ?? new Date(),
      },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phone: true,
            role: true,
          },
        },
        staff: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
    });

    this.realtimeService.emitOrderUpdated({
      orderId: archived.id,
      orderCode: archived.orderCode,
      status: archived.status,
      branchId: archived.branchId,
      userId: archived.userId ?? null,
      action: 'archived',
    });

    const [enrichedStock] = await this.attachCurrentBranchRemainingQty([
      archived,
    ]);
    return this.enrichOrderSummary(enrichedStock);
  }
}
