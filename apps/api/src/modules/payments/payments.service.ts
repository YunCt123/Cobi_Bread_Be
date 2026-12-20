import {
  BadRequestException,
  ConflictException,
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
  Prisma,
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
import {
  ConfirmManualPaymentDto,
  QueryPendingTransfersDto,
  TrackOrderPaymentQueryDto,
  UpdateBranchPaymentConfigDto,
  UpsertBranchPaymentConfigDto,
} from './dto/branch-payment-config.dto.js';
import { VietQrService } from './vietqr.service.js';
import { parseVnpayPayDate, VnpayService } from './vnpay.service.js';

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
    private readonly vietQrService: VietQrService,
    private readonly realtimeService: RealtimeService,
    private readonly n8nService: N8nService,
  ) {}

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
        order: existing,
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
        order: current ?? existing,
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

    const breakdown = resolveOrderBreakdown(updated);

    // Đơn chuyển khoản / VietQR chuyển UNPAID -> PAID lần đầu -> gửi thông báo order-created (Telegram + Gmail) đúng 1 lần
    if (
      updated.paymentMethod === PaymentMethod.BANK_TRANSFER ||
      updated.paymentMethod === PaymentMethod.VIETQR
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

    return {
      transitioned: true,
      alreadyPaid: false,
      order: updated,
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
      order.paymentMethod !== PaymentMethod.BANK_TRANSFER
    ) {
      throw new BadRequestException(
        `Chỉ hỗ trợ xác nhận chuyển khoản cho đơn VIETQR hoặc BANK_TRANSFER (đơn hiện tại: ${order.paymentMethod})`,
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
      order.paymentMethod !== PaymentMethod.VIETQR ||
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
        paymentMethod: PaymentMethod.VIETQR,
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
      paymentMethod: { in: [PaymentMethod.VIETQR, PaymentMethod.BANK_TRANSFER] },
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
      initial.paymentMethod === PaymentMethod.VIETQR &&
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
      found.paymentMethod === PaymentMethod.VIETQR &&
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
}
