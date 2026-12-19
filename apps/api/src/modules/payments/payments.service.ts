import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BatchStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Role,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  buildOrderCreatedWebhookPayload,
  buildWebhookItemsFromOrderItems,
} from '../orders/order-notification.helper.js';
import { resolveOrderBreakdown } from '../orders/shipping-fee.helper.js';
import { parseVnpayPayDate, VnpayService } from './vnpay.service.js';

export interface VnpayIpnResponse {
  RspCode: '00' | '01' | '02' | '04' | '97' | '99';
  Message: string;
}

function readQueryString(
  query: Record<string, unknown>,
  key: string,
): string | null {
  const val = query[key];
  if (val === undefined || val === null) return null;
  const str = Array.isArray(val) ? String(val[0] ?? '') : String(val);
  const trimmed = str.trim();
  return trimmed !== '' ? trimmed : null;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly vnpayService: VnpayService,
    private readonly realtimeService: RealtimeService,
    private readonly n8nService: N8nService,
  ) {}

  async createVnpayPaymentForOrder(
    orderId: string,
    userRole: Role,
    userId: string,
    ipAddr?: string,
    locale?: 'vn' | 'en',
  ) {
    // Kiểm tra cấu hình VNPAY trước để trả lỗi 503 rõ ràng nếu thiếu biến môi trường
    this.vnpayService.getConfig();

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${orderId}`);
    }

    if (userRole !== Role.ADMIN && order.userId !== userId) {
      throw new ForbiddenException(
        'Bạn không có quyền khởi tạo thanh toán cho đơn hàng này',
      );
    }

    if (order.paymentMethod !== PaymentMethod.BANK_TRANSFER) {
      throw new BadRequestException(
        'Chỉ hỗ trợ thanh toán VNPAY cho đơn hàng có phương thức BANK_TRANSFER',
      );
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException(
        'Không thể thanh toán cho đơn hàng đã bị hủy',
      );
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new BadRequestException('Đơn hàng này đã được thanh toán trước đó');
    }

    const result = this.vnpayService.createPaymentUrl({
      orderCode: order.orderCode,
      totalAmount: order.totalAmount,
      ipAddr,
      locale,
    });

    return {
      paymentUrl: result.paymentUrl,
      txnRef: result.txnRef,
      orderId: order.id,
      orderCode: order.orderCode,
      amount: order.totalAmount,
      expiresAt: result.expiresAt,
    };
  }

  async getOrderPaymentInfo(
    orderId: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderCode: true,
        userId: true,
        branchId: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        discountAmount: true,
        shippingFee: true,
        totalAmount: true,
        paidAt: true,
        paymentReference: true,
        updatedAt: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${orderId}`);
    }

    if (
      (userRole === Role.CUSTOMER || userRole === Role.B2B) &&
      order.userId !== userId
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền xem thông tin thanh toán của đơn hàng này',
      );
    }

    if (
      (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) &&
      (!userBranchId || order.branchId !== userBranchId)
    ) {
      throw new ForbiddenException(
        'Bạn chỉ có quyền xem đơn hàng thuộc chi nhánh của mình',
      );
    }

    return {
      orderId: order.id,
      orderCode: order.orderCode,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      orderStatus: order.status,
      discountAmount: order.discountAmount,
      shippingFee: order.shippingFee,
      totalAmount: order.totalAmount,
      paidAt: order.paidAt,
      paymentReference: order.paymentReference,
      updatedAt: order.updatedAt,
    };
  }

  async handleVnpayIpn(
    query: Record<string, unknown>,
  ): Promise<VnpayIpnResponse> {
    // 1. Kiểm tra chữ ký (thiếu VNPAY_HASH_SECRET sẽ ném 503)
    const isValidSignature = this.vnpayService.verifySignature(query);
    if (!isValidSignature) {
      return { RspCode: '97', Message: 'Invalid signature' };
    }

    // 2. Tách mã đơn hàng từ vnp_TxnRef và kiểm tra tồn tại
    const txnRef = readQueryString(query, 'vnp_TxnRef');
    const orderCode = this.vnpayService.extractOrderCode(txnRef);
    if (!orderCode) {
      return { RspCode: '01', Message: 'Order not found' };
    }

    const order = await this.prisma.order.findUnique({
      where: { orderCode },
      include: {
        items: {
          select: {
            quantity: true,
            unitPrice: true,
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
      },
    });

    if (!order) {
      return { RspCode: '01', Message: 'Order not found' };
    }

    // 3. Kiểm tra số tiền (vnp_Amount = totalAmount * 100)
    const rawAmount = readQueryString(query, 'vnp_Amount');
    const vnpAmount = rawAmount !== null ? Number(rawAmount) : Number.NaN;
    if (
      !Number.isFinite(vnpAmount) ||
      vnpAmount !== order.totalAmount * 100
    ) {
      return { RspCode: '04', Message: 'Invalid amount' };
    }

    // 4. Kiểm tra idempotency: đơn đã thanh toán hoặc bị hủy rồi -> RspCode 02
    const transactionNo = readQueryString(query, 'vnp_TransactionNo');
    if (
      order.paymentStatus === PaymentStatus.PAID ||
      order.status === OrderStatus.CANCELLED ||
      (transactionNo && order.paymentReference === transactionNo)
    ) {
      return { RspCode: '02', Message: 'Order already confirmed' };
    }

    const responseCode = readQueryString(query, 'vnp_ResponseCode');
    const transactionStatus = readQueryString(query, 'vnp_TransactionStatus');
    const isPaymentSuccess =
      responseCode === '00' &&
      (!transactionStatus || transactionStatus === '00');

    // 5. Giao dịch thất bại tại VNPAY -> ghi log, không đổi trạng thái, vẫn trả 00 theo đặc tả IPN VNPAY
    if (!isPaymentSuccess) {
      this.logger.warn(
        `VNPAY IPN payment failed for ${order.orderCode} (txnRef=${txnRef}, responseCode=${responseCode}, transactionStatus=${transactionStatus})`,
      );
      return { RspCode: '00', Message: 'Confirm Success' };
    }

    // 6. Giao dịch thành công -> cập nhật UNPAID -> PAID nguyên tử trong transaction để chống bắn webhook trùng khi IPN lặp/đồng thời
    const paidAt =
      parseVnpayPayDate(readQueryString(query, 'vnp_PayDate')) ?? new Date();
    const nextStatus =
      order.status === OrderStatus.PENDING ? OrderStatus.PAID : order.status;
    const paymentReference = transactionNo ?? txnRef ?? order.orderCode;

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: order.id,
          paymentStatus: PaymentStatus.UNPAID,
          status: { not: OrderStatus.CANCELLED },
        },
        data: {
          paymentStatus: PaymentStatus.PAID,
          status: nextStatus,
          paidAt,
          paymentReference,
        },
      });

      if (claim.count === 0) {
        return null;
      }

      return tx.order.findUnique({
        where: { id: order.id },
        include: {
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  storageType: true,
                },
              },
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
        },
      });
    });

    if (!updated) {
      return { RspCode: '02', Message: 'Order already confirmed' };
    }

    this.realtimeService.emitOrderUpdated({
      orderId: updated.id,
      orderCode: updated.orderCode,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
      branchId: updated.branchId,
      userId: updated.userId ?? null,
      action: 'payment_confirmed',
    });

    const breakdown = resolveOrderBreakdown(updated);

    // Đơn BANK_TRANSFER chuyển UNPAID -> PAID lần đầu qua IPN -> bắn order-created (Telegram + Gmail) đúng 1 lần
    if (updated.paymentMethod === PaymentMethod.BANK_TRANSFER) {
      const stockMap = new Map<string, number>();
      const itemProductIds = Array.from(
        new Set((updated.items ?? []).map((it) => it.productId)),
      );
      if (updated.branchId && itemProductIds.length > 0) {
        const batches = await this.prisma.inventoryBatch.findMany({
          where: {
            branchId: updated.branchId,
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
        updated.items ?? [],
        stockMap,
      );

      await this.n8nService.emit(
        'order-created',
        buildOrderCreatedWebhookPayload({
          order: updated,
          items: webhookItems,
          subtotal: breakdown.subtotal,
          discountAmount: breakdown.discountAmount,
          shippingFee: breakdown.shippingFee,
        }),
      );
    }

    await this.n8nService.emit('order-status', {
      event: 'order-status',
      orderId: updated.id,
      orderCode: updated.orderCode,
      previousStatus: order.status,
      status: updated.status,
      paymentStatus: updated.paymentStatus,
      paymentReference: updated.paymentReference,
      paidAt: updated.paidAt,
      subtotal: breakdown.subtotal,
      discountAmount: breakdown.discountAmount,
      shippingFee: breakdown.shippingFee,
      totalAmount: updated.totalAmount,
      customerEmail: updated.customerEmail ?? null,
      shippingAddress: updated.shippingAddress,
      customer: updated.user ?? null,
      branch: updated.branch ?? null,
      updatedAt: updated.updatedAt,
    });

    return { RspCode: '00', Message: 'Confirm Success' };
  }

  async verifyVnpayReturn(query: Record<string, unknown>) {
    const isValidSignature = this.vnpayService.verifySignature(query);
    const txnRef = readQueryString(query, 'vnp_TxnRef');
    const transactionNo = readQueryString(query, 'vnp_TransactionNo');
    const responseCode = readQueryString(query, 'vnp_ResponseCode');
    const transactionStatus = readQueryString(query, 'vnp_TransactionStatus');
    const rawAmount = readQueryString(query, 'vnp_Amount');
    const parsedAmount =
      rawAmount !== null && Number.isFinite(Number(rawAmount))
        ? Math.round(Number(rawAmount) / 100)
        : null;

    const orderCode = this.vnpayService.extractOrderCode(txnRef);
    const order = orderCode
      ? await this.prisma.order.findUnique({
          where: { orderCode },
          select: {
            id: true,
            orderCode: true,
            status: true,
            paymentMethod: true,
            paymentStatus: true,
            totalAmount: true,
            paidAt: true,
            paymentReference: true,
          },
        })
      : null;

    const isGatewaySuccess =
      isValidSignature &&
      responseCode === '00' &&
      (!transactionStatus || transactionStatus === '00');

    return {
      isValidSignature,
      responseCode,
      transactionStatus,
      isGatewaySuccess,
      txnRef,
      transactionNo,
      amount: parsedAmount,
      orderCode,
      order,
    };
  }
}
