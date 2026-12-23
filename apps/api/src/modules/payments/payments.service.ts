import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  BatchStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PayosUnmatchedStatus,
  Prisma,
  Role,
} from '@prisma/client';
import type { Webhook } from '@payos/node';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  serializeBigIntCode,
  serializeOrderBigInts,
} from '../../common/utils/serialize-bigint.util.js';
import {
  buildOrderCreatedWebhookPayload,
  buildWebhookItemsFromOrderItems,
} from '../orders/order-notification.helper.js';
import { resolveOrderBreakdown } from '../orders/shipping-fee.helper.js';
import {
  ConfirmManualPaymentDto,
  QueryPendingTransfersDto,
  TrackOrderPaymentQueryDto,
  UpdateBranchPaymentConfigDto,
  UpsertBranchPaymentConfigDto,
} from './dto/branch-payment-config.dto.js';
import {
  AssignPayosUnmatchedDto,
  QueryPayosUnmatchedDto,
} from './dto/payos.dto.js';
import {
  formatPayosDescription,
  generatePayosOrderCode,
  getPayosFrontendReturnUrls,
  parsePayosTransactionDateTime,
  PayosService,
} from './payos.service.js';
import { VietQrService } from './vietqr.service.js';
import { parseVnpayPayDate, VnpayService } from './vnpay.service.js';

const PAYOS_RATE_LIMIT_WINDOW_MS = 60_000;
const PAYOS_IP_RATE_LIMIT_MAX = 15;
const PAYOS_ORDER_RATE_LIMIT_MAX = 6;

/**
 * Chính sách hết hạn đơn QR ngân hàng chờ chuyển khoản (Mục 4):
 * - Giỏ có bánh tươi trong ngày (StorageType.FRESH): giữ đơn 2 giờ.
 * - Giỏ chỉ gồm bánh đông lạnh / khô (FROZEN / AMBIENT): giữ đơn 24 giờ.
 */
export const FRESH_QR_PAYMENT_EXPIRY_HOURS = 2;
export const STANDARD_QR_PAYMENT_EXPIRY_HOURS = 24;

export function calculateQrPaymentExpiresAt(
  hasFreshItems: boolean,
  now: Date = new Date(),
): Date {
  const hours = hasFreshItems
    ? FRESH_QR_PAYMENT_EXPIRY_HOURS
    : STANDARD_QR_PAYMENT_EXPIRY_HOURS;
  return new Date(now.getTime() + hours * 60 * 60 * 1000);
}

export interface VnpayIpnResponse {
  RspCode: '00' | '01' | '02' | '04' | '97' | '99';
  Message: string;
}

export interface MarkOrderPaidParams {
  orderId: string;
  confirmedById?: string | null;
  paymentReference?: string | null;
  paidAt?: Date;
  source: 'MANUAL_ADMIN' | 'VNPAY_IPN' | 'BANK_WEBHOOK';
  deferNotifications?: boolean;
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
  private readonly ipCreateLinkBuckets = new Map<string, number[]>();
  private readonly orderCreateLinkBuckets = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly vnpayService: VnpayService,
    private readonly vietQrService: VietQrService,
    private readonly realtimeService: RealtimeService,
    private readonly n8nService: N8nService,
    @Optional() private readonly payosService?: PayosService,
  ) {}

  private checkCreateLinkRateLimit(clientIp: string, orderId: string): void {
    const now = Date.now();
    const ipRetry = this.consumeRateLimitBucket(
      this.ipCreateLinkBuckets,
      clientIp || 'unknown',
      PAYOS_IP_RATE_LIMIT_MAX,
      now,
    );
    if (ipRetry !== null) {
      throw new HttpException(
        `Bạn thao tác quá nhanh. Vui lòng thử lại sau ${ipRetry} giây.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const orderRetry = this.consumeRateLimitBucket(
      this.orderCreateLinkBuckets,
      orderId,
      PAYOS_ORDER_RATE_LIMIT_MAX,
      now,
    );
    if (orderRetry !== null) {
      throw new HttpException(
        `Đơn hàng này đang được yêu cầu tạo link quá nhanh. Vui lòng thử lại sau ${orderRetry} giây.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private consumeRateLimitBucket(
    map: Map<string, number[]>,
    key: string,
    limit: number,
    now: number,
  ): number | null {
    const cutoff = now - PAYOS_RATE_LIMIT_WINDOW_MS;
    const timestamps = (map.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= limit) {
      map.set(key, timestamps);
      return Math.max(
        1,
        Math.ceil((timestamps[0] + PAYOS_RATE_LIMIT_WINDOW_MS - now) / 1000),
      );
    }
    timestamps.push(now);
    map.set(key, timestamps);
    if (map.size > 2000) {
      for (const [k, list] of map.entries()) {
        if (list.every((ts) => ts <= cutoff)) {
          map.delete(k);
        }
      }
    }
    return null;
  }

  listSupportedBanks() {
    return this.vietQrService.listSupportedBanks();
  }

  /**
   * Trả trạng thái khả dụng VietQR theo chi nhánh cho Storefront Checkout.
   * TUYỆT ĐỐI KHÔNG select hay trả về accountNumber / accountName ở API công khai này.
   */
  async getPublicQrAvailability(branchId?: string) {
    const normalizedBranchId = branchId?.trim();
    const branches = await this.prisma.branch.findMany({
      where: {
        isActive: true,
        ...(normalizedBranchId ? { id: normalizedBranchId } : {}),
      },
      select: {
        id: true,
        name: true,
        region: true,
        paymentConfig: {
          select: {
            isEnabled: true,
            bankCode: true,
            bankName: true,
            paymentNote: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    if (normalizedBranchId && branches.length === 0) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh đang hoạt động với ID: ${normalizedBranchId}`,
      );
    }

    const items = branches.map((b) => {
      const enabled = Boolean(b.paymentConfig?.isEnabled);
      return {
        branchId: b.id,
        branchName: b.name,
        region: b.region,
        vietQrEnabled: enabled,
        bankCode: enabled ? (b.paymentConfig?.bankCode ?? null) : null,
        bankName: enabled ? (b.paymentConfig?.bankName ?? null) : null,
        paymentNote: enabled ? (b.paymentConfig?.paymentNote ?? null) : null,
      };
    });

    return normalizedBranchId ? items[0]! : items;
  }

  /**
   * Danh sách cấu hình thanh toán QR của tất cả chi nhánh cho trang Admin.
   * Che một phần số tài khoản (accountNumberMasked), KHÔNG trả số tài khoản đầy đủ ở danh sách.
   */
  async listAdminBranchConfigs() {
    const branches = await this.prisma.branch.findMany({
      select: {
        id: true,
        name: true,
        region: true,
        isActive: true,
        paymentConfig: {
          select: {
            id: true,
            branchId: true,
            bankCode: true,
            bankBin: true,
            bankName: true,
            accountNumber: true,
            accountName: true,
            isEnabled: true,
            paymentNote: true,
            updatedById: true,
            updatedBy: {
              select: {
                id: true,
                fullName: true,
                email: true,
              },
            },
            createdAt: true,
            updatedAt: true,
          },
        },
      },
      orderBy: [{ region: 'asc' }, { name: 'asc' }],
    });

    return branches.map((branch) => {
      const cfg = branch.paymentConfig;
      return {
        branchId: branch.id,
        branchName: branch.name,
        region: branch.region,
        branchIsActive: branch.isActive,
        hasConfig: Boolean(cfg),
        vietQrEnabled: Boolean(cfg?.isEnabled),
        config: cfg
          ? {
              id: cfg.id,
              branchId: cfg.branchId,
              bankCode: cfg.bankCode,
              bankBin: cfg.bankBin,
              bankName: cfg.bankName,
              accountNumberMasked: this.vietQrService.maskAccountNumber(
                cfg.accountNumber,
              ),
              accountName: cfg.accountName,
              isEnabled: cfg.isEnabled,
              paymentNote: cfg.paymentNote,
              updatedById: cfg.updatedById,
              updatedBy: cfg.updatedBy,
              createdAt: cfg.createdAt,
              updatedAt: cfg.updatedAt,
            }
          : null,
      };
    });
  }

  /**
   * Chi tiết cấu hình thanh toán QR của 1 chi nhánh cho form chỉnh sửa của ADMIN.
   */
  async getAdminBranchConfig(branchId: string) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: {
        id: true,
        name: true,
        region: true,
        isActive: true,
        paymentConfig: {
          select: {
            id: true,
            branchId: true,
            bankCode: true,
            bankBin: true,
            bankName: true,
            accountNumber: true,
            accountName: true,
            isEnabled: true,
            paymentNote: true,
            updatedById: true,
            updatedBy: {
              select: {
                id: true,
                fullName: true,
                email: true,
              },
            },
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${branchId}`,
      );
    }

    const cfg = branch.paymentConfig;
    return {
      branchId: branch.id,
      branchName: branch.name,
      region: branch.region,
      branchIsActive: branch.isActive,
      config: cfg
        ? {
            ...cfg,
            accountNumberMasked: this.vietQrService.maskAccountNumber(
              cfg.accountNumber,
            ),
          }
        : null,
    };
  }

  /**
   * Tạo mới hoặc cập nhật cấu hình thanh toán QR theo chi nhánh (chỉ ADMIN).
   * Tuyệt đối không ghi số tài khoản vào log.
   */
  async upsertBranchConfig(
    branchId: string,
    dto: UpsertBranchPaymentConfigDto,
    adminUserId: string,
  ) {
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
      select: { id: true, name: true },
    });
    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${branchId}`,
      );
    }

    const bankMeta = this.vietQrService.resolveBankMetadata({
      bankCode: dto.bankCode,
      bankBin: dto.bankBin,
      bankName: dto.bankName,
    });
    const normalizedAccountNumber = this.vietQrService.normalizeAccountNumber(
      dto.accountNumber,
    );
    const normalizedAccountName = this.vietQrService.normalizeAccountName(
      dto.accountName,
    );
    const paymentNote =
      dto.paymentNote !== undefined
        ? dto.paymentNote?.trim() || null
        : undefined;

    const saved = await this.prisma.branchPaymentConfig.upsert({
      where: { branchId },
      create: {
        branchId,
        bankCode: bankMeta.bankCode,
        bankBin: bankMeta.bankBin,
        bankName: bankMeta.bankName,
        accountNumber: normalizedAccountNumber,
        accountName: normalizedAccountName,
        isEnabled: dto.isEnabled ?? true,
        paymentNote: paymentNote ?? null,
        updatedById: adminUserId,
      },
      update: {
        bankCode: bankMeta.bankCode,
        bankBin: bankMeta.bankBin,
        bankName: bankMeta.bankName,
        accountNumber: normalizedAccountNumber,
        accountName: normalizedAccountName,
        ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
        ...(paymentNote !== undefined ? { paymentNote } : {}),
        updatedById: adminUserId,
      },
      select: {
        id: true,
        branchId: true,
        bankCode: true,
        bankBin: true,
        bankName: true,
        accountNumber: true,
        accountName: true,
        isEnabled: true,
        paymentNote: true,
        updatedById: true,
        updatedBy: {
          select: { id: true, fullName: true, email: true },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    this.logger.log(
      `Branch payment config upserted (branchId=${branchId}, bankCode=${saved.bankCode}, isEnabled=${saved.isEnabled}, updatedById=${adminUserId})`,
    );

    this.realtimeService.emitBranchUpdated({
      branchId,
      action: 'updated',
    });

    return {
      id: saved.id,
      branchId: saved.branchId,
      branchName: branch.name,
      bankCode: saved.bankCode,
      bankBin: saved.bankBin,
      bankName: saved.bankName,
      accountNumberMasked: this.vietQrService.maskAccountNumber(
        saved.accountNumber,
      ),
      accountName: saved.accountName,
      isEnabled: saved.isEnabled,
      paymentNote: saved.paymentNote,
      updatedById: saved.updatedById,
      updatedBy: saved.updatedBy,
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    };
  }

  async updateBranchConfig(
    branchId: string,
    dto: UpdateBranchPaymentConfigDto,
    adminUserId: string,
  ) {
    const existing = await this.prisma.branchPaymentConfig.findUnique({
      where: { branchId },
    });
    if (!existing) {
      throw new NotFoundException(
        `Chi nhánh '${branchId}' chưa có cấu hình thanh toán QR để cập nhật`,
      );
    }

    const bankMeta =
      dto.bankCode !== undefined ||
      dto.bankBin !== undefined ||
      dto.bankName !== undefined
        ? this.vietQrService.resolveBankMetadata({
            bankCode: dto.bankCode ?? existing.bankCode,
            bankBin: dto.bankBin ?? (dto.bankCode ? undefined : existing.bankBin),
            bankName: dto.bankName ?? (dto.bankCode ? undefined : existing.bankName),
          })
        : null;

    const normalizedAccountNumber =
      dto.accountNumber !== undefined
        ? this.vietQrService.normalizeAccountNumber(dto.accountNumber)
        : undefined;
    const normalizedAccountName =
      dto.accountName !== undefined
        ? this.vietQrService.normalizeAccountName(dto.accountName)
        : undefined;

    const updated = await this.prisma.branchPaymentConfig.update({
      where: { branchId },
      data: {
        ...(bankMeta
          ? {
              bankCode: bankMeta.bankCode,
              bankBin: bankMeta.bankBin,
              bankName: bankMeta.bankName,
            }
          : {}),
        ...(normalizedAccountNumber !== undefined
          ? { accountNumber: normalizedAccountNumber }
          : {}),
        ...(normalizedAccountName !== undefined
          ? { accountName: normalizedAccountName }
          : {}),
        ...(dto.isEnabled !== undefined ? { isEnabled: dto.isEnabled } : {}),
        ...(dto.paymentNote !== undefined
          ? { paymentNote: dto.paymentNote?.trim() || null }
          : {}),
        updatedById: adminUserId,
      },
      select: {
        id: true,
        branchId: true,
        bankCode: true,
        bankBin: true,
        bankName: true,
        accountNumber: true,
        accountName: true,
        isEnabled: true,
        paymentNote: true,
        updatedById: true,
        updatedBy: {
          select: { id: true, fullName: true, email: true },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    this.logger.log(
      `Branch payment config updated (branchId=${branchId}, bankCode=${updated.bankCode}, isEnabled=${updated.isEnabled}, updatedById=${adminUserId})`,
    );

    this.realtimeService.emitBranchUpdated({
      branchId,
      action: 'updated',
    });

    return {
      id: updated.id,
      branchId: updated.branchId,
      bankCode: updated.bankCode,
      bankBin: updated.bankBin,
      bankName: updated.bankName,
      accountNumberMasked: this.vietQrService.maskAccountNumber(
        updated.accountNumber,
      ),
      accountName: updated.accountName,
      isEnabled: updated.isEnabled,
      paymentNote: updated.paymentNote,
      updatedById: updated.updatedById,
      updatedBy: updated.updatedBy,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  }

  async deleteBranchConfig(branchId: string, adminUserId: string) {
    const existing = await this.prisma.branchPaymentConfig.findUnique({
      where: { branchId },
      select: { id: true, branchId: true },
    });
    if (!existing) {
      throw new NotFoundException(
        `Chi nhánh '${branchId}' chưa có cấu hình thanh toán QR`,
      );
    }

    await this.prisma.branchPaymentConfig.delete({
      where: { branchId },
    });

    this.logger.log(
      `Branch payment config deleted (branchId=${branchId}, deletedById=${adminUserId})`,
    );

    this.realtimeService.emitBranchUpdated({
      branchId,
      action: 'updated',
    });

    return {
      deleted: true,
      branchId,
    };
  }

  buildOrderVietQrData(
    order: {
      orderCode: string;
      totalAmount: number;
      shippingFee?: number | null;
      paymentExpiresAt?: Date | null;
    },
    config: {
      bankCode: string;
      bankBin: string;
      bankName: string;
      accountNumber: string;
      accountName: string;
      paymentNote?: string | null;
    },
  ) {
    const qrPayload = this.vietQrService.buildQrPayload({
      bankBin: config.bankBin,
      accountNumber: config.accountNumber,
      amount: order.totalAmount,
      transferContent: order.orderCode,
    });

    return {
      qrPayload,
      bankCode: config.bankCode,
      bankBin: config.bankBin,
      bankName: config.bankName,
      accountNumber: config.accountNumber,
      accountName: config.accountName,
      amount: order.totalAmount,
      shippingFee: order.shippingFee ?? 0,
      transferContent: order.orderCode,
      paymentNote: config.paymentNote ?? null,
      expiresAt: order.paymentExpiresAt
        ? order.paymentExpiresAt.toISOString()
        : null,
    };
  }

  /**
   * Sinh dữ liệu VietQR cho đơn VIETQR vừa tạo (trả kèm ngay trong response POST /orders).
   * Trả null nếu đơn không phải VIETQR hoặc chi nhánh chưa bật cấu hình.
   */
  async getVietQrForOrder(order: {
    orderCode: string;
    totalAmount: number;
    shippingFee?: number | null;
    paymentMethod: PaymentMethod;
    paymentExpiresAt?: Date | null;
    branchId: string | null;
  }) {
    if (order.paymentMethod !== PaymentMethod.VIETQR || !order.branchId) {
      return null;
    }
    const cfg = await this.prisma.branchPaymentConfig.findUnique({
      where: { branchId: order.branchId },
    });
    if (!cfg || !cfg.isEnabled) {
      return null;
    }
    return this.buildOrderVietQrData(order, cfg);
  }

  /**
   * Hàm dùng chung idempotent chuyển đơn UNPAID -> PAID nguyên tử.
   * Dùng cho:
   * 1. Phương án 1 (Admin / Branch Manager bấm xác nhận đã nhận tiền VietQR / chuyển khoản)
   * 2. VNPAY IPN Callback
   * 3. Mở sẵn cho Phương án 2 (Webhook biến động số dư SePay / Casso) mà không cần đổi schema.
   *
   * Đảm bảo: gọi lần 2 hoặc gọi đồng thời KHÔNG bắn lại thông báo Telegram/Gmail, KHÔNG ghi đè/cộng trùng doanh thu.
   */
  async markOrderPaidOnce(params: MarkOrderPaidParams) {
    const existing = await this.prisma.order.findUnique({
      where: { id: params.orderId },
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

    if (!existing) {
      throw new NotFoundException(
        `Không tìm thấy đơn hàng với ID: ${params.orderId}`,
      );
    }

    if (existing.paymentStatus === PaymentStatus.PAID) {
      return {
        transitioned: false,
        alreadyPaid: true,
        order: serializeOrderBigInts(existing),
      };
    }

    if (existing.status === OrderStatus.CANCELLED) {
      throw new BadRequestException(
        `Đơn hàng ${existing.orderCode} đã bị hủy, không thể xác nhận thanh toán`,
      );
    }

    const paidAt = params.paidAt ?? new Date();
    const nextStatus =
      existing.status === OrderStatus.PENDING
        ? OrderStatus.PAID
        : existing.status;

    const trimmedRef = params.paymentReference?.trim() || null;
    if (trimmedRef && (this.prisma.order as any).findFirst) {
      const conflictOrder = await this.prisma.order.findFirst({
        where: {
          paymentReference: trimmedRef,
          id: { not: existing.id },
        },
        select: { id: true, orderCode: true },
      });
      if (conflictOrder) {
        throw new ConflictException(
          `Mã tham chiếu thanh toán '${trimmedRef}' đã được gắn cho đơn khác (${conflictOrder.orderCode})`,
        );
      }
    }

    const effectiveReference =
      trimmedRef ??
      existing.paymentReference ??
      (params.source === 'MANUAL_ADMIN'
        ? `MANUAL-${existing.orderCode}`
        : existing.orderCode);

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: existing.id,
          paymentStatus: PaymentStatus.UNPAID,
          status: { not: OrderStatus.CANCELLED },
        },
        data: {
          paymentStatus: PaymentStatus.PAID,
          status: nextStatus,
          paidAt,
          paymentReference: effectiveReference,
          ...(params.confirmedById !== undefined
            ? { confirmedById: params.confirmedById }
            : {}),
        },
      });

      if (claim.count === 0) {
        return null;
      }

      return tx.order.findUnique({
        where: { id: existing.id },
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
      const current = await this.prisma.order.findUnique({
        where: { id: existing.id },
      });
      return {
        transitioned: false,
        alreadyPaid: current?.paymentStatus === PaymentStatus.PAID,
        order: serializeOrderBigInts(current ?? existing),
      };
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

    if (typeof (this.realtimeService as any).emitPaymentStatus === 'function') {
      this.realtimeService.emitPaymentStatus({
        orderId: updated.id,
        status: 'PAID',
        paymentMethod: updated.paymentMethod,
        branchId: updated.branchId,
        userId: updated.userId ?? null,
      });
    }

    const breakdown = resolveOrderBreakdown(updated);

    const dispatchNotifications = async () => {
      // Đơn chuyển khoản / VietQR / PAYOS chuyển UNPAID -> PAID lần đầu -> gửi order-created đúng 1 lần
      if (
        updated.paymentMethod === PaymentMethod.BANK_TRANSFER ||
        updated.paymentMethod === PaymentMethod.VIETQR ||
        updated.paymentMethod === PaymentMethod.PAYOS
      ) {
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
        previousStatus: existing.status,
        status: updated.status,
        paymentStatus: updated.paymentStatus,
        paymentReference: updated.paymentReference,
        confirmedById: (updated as any).confirmedById ?? null,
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
    };

    if (params.deferNotifications) {
      void dispatchNotifications().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Async notification failed for order ${updated.orderCode}: ${message}`,
        );
      });
    } else {
      await dispatchNotifications();
    }

    return {
      transitioned: true,
      alreadyPaid: false,
      order: serializeOrderBigInts(updated),
    };
  }

  /**
   * Phương án 1: Admin hoặc Quản lý đúng chi nhánh xác nhận đã nhận tiền chuyển khoản / VietQR.
   * Idempotent: bấm xác nhận lần 2 trả thành công alreadyPaid=true mà không bắn lại thông báo.
   */
  async confirmManualTransferPayment(
    orderId: string,
    dto: ConfirmManualPaymentDto,
    actor: {
      userId: string;
      role: Role;
      branchId?: string | null;
    },
  ) {
    if (actor.role !== Role.ADMIN && actor.role !== Role.BRANCH_MANAGER) {
      throw new ForbiddenException(
        'Chỉ ADMIN hoặc BRANCH_MANAGER mới có quyền xác nhận đã nhận tiền chuyển khoản',
      );
    }

    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderCode: true,
        branchId: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
      },
    });

    if (!order) {
      throw new NotFoundException(
        `Không tìm thấy đơn hàng với ID: ${orderId}`,
      );
    }

    if (actor.role === Role.BRANCH_MANAGER) {
      if (!actor.branchId || order.branchId !== actor.branchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xác nhận thanh toán cho đơn hàng thuộc chi nhánh mình quản lý',
        );
      }
    }

    if (
      order.paymentMethod !== PaymentMethod.VIETQR &&
      order.paymentMethod !== PaymentMethod.BANK_TRANSFER &&
      order.paymentMethod !== PaymentMethod.PAYOS
    ) {
      throw new BadRequestException(
        `Chỉ hỗ trợ xác nhận chuyển khoản cho đơn VIETQR, PAYOS hoặc BANK_TRANSFER (đơn hiện tại: ${order.paymentMethod})`,
      );
    }

    const result = await this.markOrderPaidOnce({
      orderId: order.id,
      confirmedById: actor.userId,
      paymentReference: dto.paymentReference,
      source: 'MANUAL_ADMIN',
    });

    this.logger.log(
      `Manual payment confirmation processed (orderCode=${order.orderCode}, transitioned=${result.transitioned}, alreadyPaid=${result.alreadyPaid}, confirmedById=${actor.userId})`,
    );

    return {
      orderId: result.order.id,
      orderCode: result.order.orderCode,
      status: result.order.status,
      paymentMethod: result.order.paymentMethod,
      paymentStatus: result.order.paymentStatus,
      paidAt: result.order.paidAt,
      paymentReference: result.order.paymentReference,
      confirmedById: (result.order as any).confirmedById ?? actor.userId,
      transitioned: result.transitioned,
      alreadyPaid: result.alreadyPaid,
    };
  }

  /**
   * Hủy 1 đơn VietQR đã quá hạn chờ thanh toán (UNPAID + PENDING + paymentExpiresAt <= now)
   * và hoàn lại tồn kho chỉ vào các lô (batchId) còn hạn sử dụng & đang AVAILABLE.
   */
  async expireSingleOrderIfOverdue(orderId: string, now: Date = new Date()) {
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
        paymentExpiresAt: true,
        items: {
          select: {
            id: true,
            productId: true,
            batchId: true,
            quantity: true,
          },
        },
      },
    });

    if (
      !order ||
      (order.paymentMethod !== PaymentMethod.VIETQR &&
        order.paymentMethod !== PaymentMethod.PAYOS) ||
      order.paymentStatus !== PaymentStatus.UNPAID ||
      order.status !== OrderStatus.PENDING ||
      !order.paymentExpiresAt ||
      order.paymentExpiresAt > now
    ) {
      return {
        expired: false,
        restoredQuantity: 0,
        skippedExpiredQuantity: 0,
      };
    }

    const txResult = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.order.updateMany({
        where: {
          id: order.id,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.UNPAID,
        },
        data: {
          status: OrderStatus.CANCELLED,
        },
      });

      if (claim.count === 0) {
        return null;
      }

      let restoredQuantity = 0;
      let skippedExpiredQuantity = 0;
      const restoredProductIds = new Set<string>();

      for (const item of order.items) {
        if (!item.batchId) {
          continue;
        }

        const batch = await tx.inventoryBatch.findUnique({
          where: { id: item.batchId },
          select: {
            id: true,
            status: true,
            expiresAt: true,
          },
        });

        if (
          batch &&
          batch.status === BatchStatus.AVAILABLE &&
          batch.expiresAt > now
        ) {
          await tx.inventoryBatch.update({
            where: { id: batch.id },
            data: { quantity: { increment: item.quantity } },
          });
          await tx.product.update({
            where: { id: item.productId },
            data: { quantity: { increment: item.quantity } },
          });
          restoredQuantity += item.quantity;
          restoredProductIds.add(item.productId);
        } else {
          skippedExpiredQuantity += item.quantity;
        }
      }

      return {
        restoredQuantity,
        skippedExpiredQuantity,
        restoredProductIds: Array.from(restoredProductIds),
      };
    });

    if (!txResult) {
      return {
        expired: false,
        restoredQuantity: 0,
        skippedExpiredQuantity: 0,
      };
    }

    this.realtimeService.emitOrderUpdated({
      orderId: order.id,
      orderCode: order.orderCode,
      status: OrderStatus.CANCELLED,
      paymentStatus: PaymentStatus.UNPAID,
      branchId: order.branchId,
      userId: order.userId ?? null,
      action: 'payment_expired_cancelled',
    });

    if (typeof (this.realtimeService as any).emitPaymentStatus === 'function') {
      this.realtimeService.emitPaymentStatus({
        orderId: order.id,
        status: 'EXPIRED',
        paymentMethod: order.paymentMethod,
        branchId: order.branchId,
        userId: order.userId ?? null,
      });
    }

    if (order.branchId && txResult.restoredProductIds.length > 0) {
      this.realtimeService.emitInventoryUpdated({
        branchId: order.branchId,
        productIds: txResult.restoredProductIds,
        action: 'qr_order_expired_restored',
      });
    }

    return {
      expired: true,
      orderId: order.id,
      orderCode: order.orderCode,
      restoredQuantity: txResult.restoredQuantity,
      skippedExpiredQuantity: txResult.skippedExpiredQuantity,
    };
  }

  /**
   * Quét hàng loạt các đơn VietQR quá hạn chưa thanh toán (UNPAID + PENDING + paymentExpiresAt <= now).
   */
  async expireOverdueQrOrders(now: Date = new Date()) {
    const overdueOrders = await this.prisma.order.findMany({
      where: {
        paymentMethod: { in: [PaymentMethod.VIETQR, PaymentMethod.PAYOS] },
        paymentStatus: PaymentStatus.UNPAID,
        status: OrderStatus.PENDING,
        paymentExpiresAt: {
          not: null,
          lte: now,
        },
      },
      select: { id: true },
      orderBy: { paymentExpiresAt: 'asc' },
      take: 100,
    });

    let cancelledCount = 0;
    let totalRestoredQuantity = 0;
    let totalSkippedExpiredQuantity = 0;
    const cancelledOrderCodes: string[] = [];

    for (const row of overdueOrders) {
      const res = await this.expireSingleOrderIfOverdue(row.id, now);
      if (res.expired) {
        cancelledCount += 1;
        totalRestoredQuantity += res.restoredQuantity;
        totalSkippedExpiredQuantity += res.skippedExpiredQuantity;
        if (res.orderCode) {
          cancelledOrderCodes.push(res.orderCode);
        }
      }
    }

    return {
      checkedAt: now.toISOString(),
      foundOverdueCount: overdueOrders.length,
      cancelledCount,
      totalRestoredQuantity,
      totalSkippedExpiredQuantity,
      cancelledOrderCodes,
    };
  }

  /**
   * Danh sách đơn chờ chuyển khoản (VIETQR + BANK_TRANSFER đang UNPAID và chưa hủy) cho Admin / Branch Manager đối chiếu sao kê.
   */
  async listPendingTransfers(
    query: QueryPendingTransfersDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    if (query.autoSweepExpired !== 'false') {
      await this.expireOverdueQrOrders();
    }

    const where: Prisma.OrderWhereInput = {
      paymentMethod: {
        in: [
          PaymentMethod.VIETQR,
          PaymentMethod.PAYOS,
          PaymentMethod.BANK_TRANSFER,
        ],
      },
      paymentStatus: PaymentStatus.UNPAID,
      status: { not: OrderStatus.CANCELLED },
    };

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      where.branchId = userBranchId;
    } else if (
      query.branchId &&
      query.branchId.trim() !== '' &&
      query.branchId.trim().toLowerCase() !== 'all'
    ) {
      where.branchId = query.branchId.trim();
    }

    const now = new Date();
    const orders = await this.prisma.order.findMany({
      where,
      select: {
        id: true,
        orderCode: true,
        branchId: true,
        source: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        deliveryType: true,
        discountAmount: true,
        shippingFee: true,
        totalAmount: true,
        customerEmail: true,
        shippingAddress: true,
        paymentExpiresAt: true,
        createdAt: true,
        branch: {
          select: {
            id: true,
            name: true,
            region: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return orders.map((order) => {
      const shipping = (order.shippingAddress ?? {}) as Record<string, unknown>;
      return {
        orderId: order.id,
        orderCode: order.orderCode,
        branchId: order.branchId,
        branchName: order.branch?.name ?? null,
        region: order.branch?.region ?? null,
        source: order.source,
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        deliveryType: order.deliveryType,
        discountAmount: order.discountAmount,
        shippingFee: order.shippingFee,
        totalAmount: order.totalAmount,
        transferContent: order.orderCode,
        customerName: String(
          shipping.recipientName ?? shipping.fullName ?? 'Khách hàng',
        ),
        customerPhone: String(shipping.phone ?? ''),
        customerEmail: order.customerEmail,
        paymentExpiresAt: order.paymentExpiresAt,
        isExpired: Boolean(
          order.paymentExpiresAt && order.paymentExpiresAt <= now,
        ),
        createdAt: order.createdAt,
      };
    });
  }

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
    const initial = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        userId: true,
        branchId: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });

    if (!initial) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${orderId}`);
    }

    if (
      (userRole === Role.CUSTOMER || userRole === Role.B2B) &&
      initial.userId !== userId
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền xem thông tin thanh toán của đơn hàng này',
      );
    }

    if (
      (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) &&
      (!userBranchId || initial.branchId !== userBranchId)
    ) {
      throw new ForbiddenException(
        'Bạn chỉ có quyền xem đơn hàng thuộc chi nhánh của mình',
      );
    }

    const now = new Date();
    if (
      (initial.paymentMethod === PaymentMethod.VIETQR ||
        initial.paymentMethod === PaymentMethod.PAYOS) &&
      initial.paymentStatus === PaymentStatus.UNPAID &&
      initial.status === OrderStatus.PENDING &&
      initial.paymentExpiresAt &&
      initial.paymentExpiresAt <= now
    ) {
      await this.expireSingleOrderIfOverdue(orderId, now);
    }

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
        paymentExpiresAt: true,
        paymentReference: true,
        confirmedById: true,
        updatedAt: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${orderId}`);
    }

    let vietQr: ReturnType<PaymentsService['buildOrderVietQrData']> | null =
      null;
    if (
      order.paymentMethod === PaymentMethod.VIETQR &&
      order.paymentStatus === PaymentStatus.UNPAID &&
      order.status !== OrderStatus.CANCELLED &&
      order.branchId &&
      (this.prisma as any).branchPaymentConfig?.findUnique
    ) {
      const cfg = await this.prisma.branchPaymentConfig.findUnique({
        where: { branchId: order.branchId },
      });
      if (cfg && cfg.isEnabled) {
        vietQr = this.buildOrderVietQrData(order, cfg);
      }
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
      paymentExpiresAt: order.paymentExpiresAt,
      isExpired: Boolean(
        order.paymentStatus === PaymentStatus.UNPAID &&
          order.paymentExpiresAt &&
          order.paymentExpiresAt <= now,
      ),
      paymentReference: order.paymentReference,
      confirmedById: order.confirmedById,
      vietQr,
      updatedAt: order.updatedAt,
    };
  }

  /**
   * Hỗ trợ trang chờ thanh toán (polling) cho cả khách đã đăng nhập lẫn khách vãng lai (khớp đồng thời orderCode + email).
   * Chỉ trả kèm chuỗi VietQR khi đơn còn UNPAID, chưa hủy, chưa hết hạn và truyền includeQr=true.
   */
  async trackOrderPayment(query: TrackOrderPaymentQueryDto) {
    const orderCode = query.orderCode.trim();
    const email = query.email.trim().toLowerCase();

    const found = await this.prisma.order.findUnique({
      where: { orderCode },
      select: {
        id: true,
        orderCode: true,
        branchId: true,
        customerEmail: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        paymentExpiresAt: true,
      },
    });

    if (
      !found ||
      !found.customerEmail ||
      found.customerEmail.trim().toLowerCase() !== email
    ) {
      throw new NotFoundException(
        'Không tìm thấy đơn hàng khớp mã đơn và email đã cung cấp',
      );
    }

    const now = new Date();
    if (
      (found.paymentMethod === PaymentMethod.VIETQR ||
        found.paymentMethod === PaymentMethod.PAYOS) &&
      found.paymentStatus === PaymentStatus.UNPAID &&
      found.status === OrderStatus.PENDING &&
      found.paymentExpiresAt &&
      found.paymentExpiresAt <= now
    ) {
      await this.expireSingleOrderIfOverdue(found.id, now);
    }

    const order = await this.prisma.order.findUnique({
      where: { id: found.id },
      select: {
        id: true,
        orderCode: true,
        branchId: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        discountAmount: true,
        shippingFee: true,
        totalAmount: true,
        paidAt: true,
        paymentExpiresAt: true,
        updatedAt: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Không tìm thấy đơn hàng');
    }

    let vietQr: ReturnType<PaymentsService['buildOrderVietQrData']> | null =
      null;
    if (
      query.includeQr === 'true' &&
      order.paymentMethod === PaymentMethod.VIETQR &&
      order.paymentStatus === PaymentStatus.UNPAID &&
      order.status !== OrderStatus.CANCELLED &&
      order.branchId
    ) {
      const cfg = await this.prisma.branchPaymentConfig.findUnique({
        where: { branchId: order.branchId },
      });
      if (cfg && cfg.isEnabled) {
        vietQr = this.buildOrderVietQrData(order, cfg);
      }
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
      paymentExpiresAt: order.paymentExpiresAt,
      isExpired: Boolean(
        order.paymentStatus === PaymentStatus.UNPAID &&
          order.paymentExpiresAt &&
          order.paymentExpiresAt <= now,
      ),
      ...(vietQr ? { vietQr } : {}),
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

    // 6. Giao dịch thành công -> dùng chung markOrderPaidOnce nguyên tử, idempotent
    const paidAt =
      parseVnpayPayDate(readQueryString(query, 'vnp_PayDate')) ?? new Date();
    const paymentReference = transactionNo ?? txnRef ?? order.orderCode;

    const result = await this.markOrderPaidOnce({
      orderId: order.id,
      confirmedById: null,
      paymentReference,
      paidAt,
      source: 'VNPAY_IPN',
    });

    if (!result.transitioned) {
      return { RspCode: '02', Message: 'Order already confirmed' };
    }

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

  private assertPayosConfigured(): PayosService {
    if (!this.payosService || !this.payosService.isConfigured()) {
      throw new ServiceUnavailableException({
        code: 'payos_not_configured',
        message: 'payOS chưa được cấu hình biến môi trường trên máy chủ',
      });
    }
    return this.payosService;
  }

  getPayosStatus(): { configured: boolean } {
    return {
      configured: Boolean(this.payosService?.isConfigured()),
    };
  }

  private async recordUnmatchedPayment(params: {
    reference: string;
    paymentLinkId?: string | null;
    orderCode?: bigint | number | null;
    amount: number;
    currency?: string | null;
    description?: string | null;
    accountNumber?: string | null;
    transactionDateTime?: string | null;
    reason: string;
    rawPayload: Record<string, unknown>;
  }) {
    const reference = params.reference?.trim();
    if (!reference) {
      return null;
    }

    const orderCodeBigInt =
      params.orderCode !== undefined && params.orderCode !== null
        ? BigInt(params.orderCode)
        : null;

    return this.prisma.payosUnmatchedPayment.upsert({
      where: { reference },
      create: {
        reference,
        paymentLinkId: params.paymentLinkId ?? null,
        orderCode: orderCodeBigInt,
        amount: Math.round(params.amount),
        currency: params.currency ?? 'VND',
        description: params.description ?? null,
        accountNumber: params.accountNumber ?? null,
        transactionDateTime: params.transactionDateTime ?? null,
        reason: params.reason,
        status: PayosUnmatchedStatus.UNMATCHED,
        rawPayload: params.rawPayload as Prisma.InputJsonValue,
      },
      update: {},
    });
  }

  /**
   * Tạo hoặc tái sử dụng link thanh toán payOS cho đơn PAYOS chưa PAID.
   * - Số tiền luôn lấy từ `order.totalAmount` trong DB.
   * - Nếu đã có `payosOrderCode` + `payosCheckoutUrl` và trạng thái phía payOS còn PENDING -> trả link cũ.
   * - Lưu `payosOrderCode` vào Order trước khi gọi payOS để tránh race condition / mất mapping.
   */
  async createPayosPaymentLink(
    orderId: string,
    actorUserId: string | null,
    clientIp: string,
  ) {
    const payos = this.assertPayosConfigured();
    this.checkCreateLinkRateLimit(clientIp, orderId);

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
        totalAmount: true,
        paymentExpiresAt: true,
        payosOrderCode: true,
        payosPaymentLinkId: true,
        payosCheckoutUrl: true,
        payosQrCode: true,
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${orderId}`);
    }

    if (order.paymentMethod !== PaymentMethod.PAYOS) {
      throw new BadRequestException(
        `Đơn hàng ${order.orderCode} không sử dụng phương thức PAYOS (hiện tại: ${order.paymentMethod})`,
      );
    }

    const now = new Date();
    if (
      order.paymentStatus === PaymentStatus.UNPAID &&
      order.status === OrderStatus.PENDING &&
      order.paymentExpiresAt &&
      order.paymentExpiresAt <= now
    ) {
      await this.expireSingleOrderIfOverdue(order.id, now);
      throw new BadRequestException(
        `Đơn hàng ${order.orderCode} đã hết hạn thanh toán và đã được hủy`,
      );
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new BadRequestException(
        `Đơn hàng ${order.orderCode} đã được thanh toán`,
      );
    }

    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException(
        `Đơn hàng ${order.orderCode} đã bị hủy, không thể tạo link thanh toán`,
      );
    }

    const description = formatPayosDescription(order.orderCode);

    // Nếu đã có link cũ -> kiểm tra còn PENDING trên payOS thì tái dùng
    if (order.payosOrderCode && order.payosCheckoutUrl) {
      const existingOrderCodeNum = Number(order.payosOrderCode);
      try {
        const existingLink = await payos.getPaymentLink(existingOrderCodeNum);
        if (existingLink.status === 'PENDING') {
          return {
            orderId: order.id,
            orderCode: existingOrderCodeNum,
            amount: order.totalAmount,
            checkoutUrl: order.payosCheckoutUrl,
            qrCode: order.payosQrCode ?? null,
            accountNumber: null,
            accountName: null,
            description,
            expiresAt: order.paymentExpiresAt
              ? order.paymentExpiresAt.toISOString()
              : null,
          };
        }
        if (existingLink.status === 'PAID') {
          throw new BadRequestException(
            `Đơn hàng ${order.orderCode} đã được thanh toán trên payOS`,
          );
        }
      } catch (error: unknown) {
        if (error instanceof BadRequestException) {
          throw error;
        }
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Không thể kiểm tra link payOS cũ cho đơn ${order.orderCode} (sẽ tạo link mới): ${msg}`,
        );
      }
    }

    const newPayosOrderCode = generatePayosOrderCode();
    // Lưu orderCode vào Order trước khi gọi payOS để không bao giờ mất mapping nếu callback về nhanh
    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        payosOrderCode: BigInt(newPayosOrderCode),
      },
    });

    const { returnUrl, cancelUrl } = getPayosFrontendReturnUrls(order.id);
    const expiredAtUnix = order.paymentExpiresAt
      ? Math.floor(order.paymentExpiresAt.getTime() / 1000)
      : undefined;

    const created = await payos.createPaymentLink({
      orderCode: newPayosOrderCode,
      amount: order.totalAmount,
      description,
      returnUrl,
      cancelUrl,
      ...(expiredAtUnix && expiredAtUnix > Math.floor(Date.now() / 1000)
        ? { expiredAt: expiredAtUnix }
        : {}),
    });

    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        payosPaymentLinkId: created.paymentLinkId ?? null,
        payosCheckoutUrl: created.checkoutUrl ?? null,
        payosQrCode: created.qrCode ?? null,
      },
    });

    void actorUserId;
    return {
      orderId: order.id,
      orderCode: newPayosOrderCode,
      amount: order.totalAmount,
      checkoutUrl: created.checkoutUrl ?? null,
      qrCode: created.qrCode ?? null,
      accountNumber: created.accountNumber ?? null,
      accountName: created.accountName ?? null,
      description: created.description ?? description,
      expiresAt: created.expiredAt
        ? new Date(created.expiredAt * 1000).toISOString()
        : order.paymentExpiresAt
          ? order.paymentExpiresAt.toISOString()
          : null,
    };
  }

  /**
   * Webhook payOS:
   * - Thiếu env -> 503
   * - Sai chữ ký -> 400 (không đổi trạng thái đơn nào)
   * - `code !== '00'` -> 200 (ack)
   * - Trùng reference / đã PAID -> 200 (không lặp thông báo)
   * - Lệch tiền / không thấy đơn / đơn đã hủy hoặc hết hạn -> ghi unmatched (idempotent theo reference), trả 200
   * - Khớp đúng -> gọi lại markOrderPaidOnce với deferNotifications=true để trả 200 nhanh
   */
  async handlePayosWebhook(body: Record<string, unknown>) {
    const payos = this.assertPayosConfigured();

    let verified;
    try {
      verified = await payos.verifyWebhook(body as unknown as Webhook);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`payOS webhook signature invalid: ${message}`);
      throw new BadRequestException({
        code: 'invalid_payos_signature',
        message: 'Chữ ký webhook payOS không hợp lệ',
      });
    }

    if (verified.code !== '00') {
      return {
        success: true,
        ignored: true,
        reason: 'non_success_code',
      };
    }

    const verifiedOrderCode = BigInt(verified.orderCode);
    const verifiedAmount = Math.round(Number(verified.amount));
    const reference = String(verified.reference ?? '').trim();

    const order = await this.prisma.order.findUnique({
      where: { payosOrderCode: verifiedOrderCode },
      select: {
        id: true,
        orderCode: true,
        status: true,
        paymentMethod: true,
        paymentStatus: true,
        paymentReference: true,
        totalAmount: true,
        paymentExpiresAt: true,
      },
    });

    if (!order) {
      await this.recordUnmatchedPayment({
        reference,
        paymentLinkId: verified.paymentLinkId,
        orderCode: verifiedOrderCode,
        amount: verifiedAmount,
        currency: verified.currency,
        description: verified.description,
        accountNumber: verified.accountNumber,
        transactionDateTime: verified.transactionDateTime,
        reason: 'ORDER_NOT_FOUND',
        rawPayload: verified as unknown as Record<string, unknown>,
      });
      return {
        success: true,
        unmatched: true,
        reason: 'ORDER_NOT_FOUND',
      };
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      return {
        success: true,
        alreadyPaid: true,
        orderId: order.id,
      };
    }

    if (order.status === OrderStatus.CANCELLED) {
      await this.recordUnmatchedPayment({
        reference,
        paymentLinkId: verified.paymentLinkId,
        orderCode: verifiedOrderCode,
        amount: verifiedAmount,
        currency: verified.currency,
        description: verified.description,
        accountNumber: verified.accountNumber,
        transactionDateTime: verified.transactionDateTime,
        reason: 'ORDER_CANCELLED',
        rawPayload: verified as unknown as Record<string, unknown>,
      });
      return {
        success: true,
        unmatched: true,
        reason: 'ORDER_CANCELLED',
      };
    }

    const now = new Date();
    if (order.paymentExpiresAt && order.paymentExpiresAt <= now) {
      await this.recordUnmatchedPayment({
        reference,
        paymentLinkId: verified.paymentLinkId,
        orderCode: verifiedOrderCode,
        amount: verifiedAmount,
        currency: verified.currency,
        description: verified.description,
        accountNumber: verified.accountNumber,
        transactionDateTime: verified.transactionDateTime,
        reason: 'ORDER_EXPIRED',
        rawPayload: verified as unknown as Record<string, unknown>,
      });
      return {
        success: true,
        unmatched: true,
        reason: 'ORDER_EXPIRED',
      };
    }

    if (verifiedAmount !== order.totalAmount) {
      const reason =
        verifiedAmount < order.totalAmount
          ? 'AMOUNT_UNDERPAID'
          : 'AMOUNT_OVERPAID';
      await this.recordUnmatchedPayment({
        reference,
        paymentLinkId: verified.paymentLinkId,
        orderCode: verifiedOrderCode,
        amount: verifiedAmount,
        currency: verified.currency,
        description: verified.description,
        accountNumber: verified.accountNumber,
        transactionDateTime: verified.transactionDateTime,
        reason,
        rawPayload: verified as unknown as Record<string, unknown>,
      });
      return {
        success: true,
        unmatched: true,
        reason,
      };
    }

    const result = await this.markOrderPaidOnce({
      orderId: order.id,
      paymentReference: reference || undefined,
      paidAt: parsePayosTransactionDateTime(verified.transactionDateTime),
      source: 'BANK_WEBHOOK',
      deferNotifications: true,
    });

    return {
      success: true,
      orderId: order.id,
      transitioned: result.transitioned,
      alreadyPaid: result.alreadyPaid,
    };
  }

  async listPayosUnmatched(query: QueryPayosUnmatchedDto) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.PayosUnmatchedPaymentWhereInput = query.status
      ? { status: query.status }
      : {};

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { reference: { contains: search, mode: 'insensitive' } },
        { paymentLinkId: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [total, rows, statusGroups] = await Promise.all([
      this.prisma.payosUnmatchedPayment.count({ where }),
      this.prisma.payosUnmatchedPayment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          assignedOrder: {
            select: {
              id: true,
              orderCode: true,
              status: true,
              paymentStatus: true,
              totalAmount: true,
            },
          },
          resolvedBy: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      }),
      this.prisma.payosUnmatchedPayment.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
    ]);

    const countOf = (st: PayosUnmatchedStatus) =>
      statusGroups.find((g) => g.status === st)?._count._all ?? 0;

    return {
      data: rows.map((row) => ({
        ...row,
        orderCode: serializeBigIntCode(row.orderCode),
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        statusCounts: {
          ALL: statusGroups.reduce((sum, g) => sum + g._count._all, 0),
          UNMATCHED: countOf(PayosUnmatchedStatus.UNMATCHED),
          ASSIGNED: countOf(PayosUnmatchedStatus.ASSIGNED),
          IGNORED: countOf(PayosUnmatchedStatus.IGNORED),
        },
      },
    };
  }

  async assignPayosUnmatched(
    unmatchedId: string,
    dto: AssignPayosUnmatchedDto,
    adminUserId: string,
  ) {
    const unmatched = await this.prisma.payosUnmatchedPayment.findUnique({
      where: { id: unmatchedId },
    });

    if (!unmatched) {
      throw new NotFoundException(
        `Không tìm thấy bản ghi đối soát payOS với ID: ${unmatchedId}`,
      );
    }

    if (unmatched.status !== PayosUnmatchedStatus.UNMATCHED) {
      throw new BadRequestException(
        `Giao dịch đối soát này đã được xử lý trước đó (trạng thái: ${unmatched.status})`,
      );
    }

    const paidResult = await this.markOrderPaidOnce({
      orderId: dto.orderId,
      confirmedById: adminUserId,
      paymentReference: unmatched.reference,
      paidAt: parsePayosTransactionDateTime(unmatched.transactionDateTime),
      source: 'MANUAL_ADMIN',
    });

    const updatedUnmatched = await this.prisma.payosUnmatchedPayment.update({
      where: { id: unmatched.id },
      data: {
        status: PayosUnmatchedStatus.ASSIGNED,
        assignedOrderId: paidResult.order.id,
        resolvedById: adminUserId,
        resolvedAt: new Date(),
      },
    });

    return {
      unmatched: {
        ...updatedUnmatched,
        orderCode: serializeBigIntCode(updatedUnmatched.orderCode),
      },
      order: {
        orderId: paidResult.order.id,
        orderCode: paidResult.order.orderCode,
        status: paidResult.order.status,
        paymentStatus: paidResult.order.paymentStatus,
        paymentReference: paidResult.order.paymentReference,
        transitioned: paidResult.transitioned,
        alreadyPaid: paidResult.alreadyPaid,
      },
    };
  }
}
