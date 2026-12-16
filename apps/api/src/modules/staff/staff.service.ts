import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  Prisma,
  Role,
  StockReportStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { CreatePosOrderDto } from '../orders/dto/create-pos-order.dto.js';
import {
  CreateStockReportDto,
  QueryStockReportsDto,
  StaffSalesReportQueryDto,
} from './dto/staff.dto.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function formatVietnamDateTime(date: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function getVietnamDateKey(date: Date): string {
  return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

function parseVietnamDayRange(
  query: StaffSalesReportQueryDto,
): { fromKey: string; toKey: string; startUtc: Date; endUtc: Date } {
  const todayKey = getVietnamDateKey(new Date());
  const fromKey = query.from ?? query.date ?? todayKey;
  const toKey = query.to ?? query.date ?? fromKey;

  const parseStartUtc = (key: string) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0) - VN_OFFSET_MS);
  };

  const startUtc = parseStartUtc(fromKey);
  const endUtc = new Date(parseStartUtc(toKey).getTime() + DAY_MS - 1);

  if (Number.isNaN(startUtc.getTime()) || Number.isNaN(endUtc.getTime())) {
    throw new BadRequestException('Khoảng ngày báo cáo không hợp lệ');
  }

  if (startUtc.getTime() > endUtc.getTime()) {
    throw new BadRequestException('Ngày bắt đầu (from) phải nhỏ hơn hoặc bằng ngày kết thúc (to)');
  }

  return { fromKey, toKey, startUtc, endUtc };
}

@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
    private readonly n8nService: N8nService,
  ) {}

  async createPosOrder(
    dto: CreatePosOrderDto,
    staffUserId: string,
    staffBranchId?: string | null,
  ) {
    return this.ordersService.createPosOrder(dto, staffUserId, staffBranchId);
  }

  async getSalesReport(
    query: StaffSalesReportQueryDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId: string | undefined;

    if (userRole === Role.STAFF || userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException(
          userRole === Role.STAFF
            ? 'Nhân viên chưa được gán vào chi nhánh nào'
            : 'Quản lý chưa được gán vào chi nhánh nào',
        );
      }
      if (query.branchId && query.branchId.trim() !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xem báo cáo bán hàng thuộc chi nhánh của mình',
        );
      }
      targetBranchId = userBranchId;
    } else if (query.branchId?.trim()) {
      targetBranchId = query.branchId.trim();
    }

    const { fromKey, toKey, startUtc, endUtc } = parseVietnamDayRange(query);

    const where: Prisma.OrderWhereInput = {
      staffId: { not: null },
      status: { not: OrderStatus.CANCELLED },
      createdAt: { gte: startUtc, lte: endUtc },
      ...(targetBranchId ? { branchId: targetBranchId } : {}),
    };

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                nameEn: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const productMap = new Map<
      string,
      {
        productId: string;
        sku: string | null;
        name: string;
        nameEn: string | null;
        quantitySold: number;
        revenue: number;
      }
    >();

    const paymentBreakdown: Record<
      string,
      { orders: number; revenue: number }
    > = {
      [PaymentMethod.CASH]: { orders: 0, revenue: 0 },
      [PaymentMethod.BANK_TRANSFER]: { orders: 0, revenue: 0 },
    };

    let totalRevenue = 0;
    let totalItemsSold = 0;

    for (const order of orders) {
      totalRevenue += order.totalAmount;
      const pmBucket = paymentBreakdown[order.paymentMethod] ?? {
        orders: 0,
        revenue: 0,
      };
      pmBucket.orders += 1;
      pmBucket.revenue += order.totalAmount;
      paymentBreakdown[order.paymentMethod] = pmBucket;

      for (const item of order.items ?? []) {
        const lineRevenue = item.quantity * item.unitPrice;
        totalItemsSold += item.quantity;

        const existing = productMap.get(item.productId);
        if (existing) {
          existing.quantitySold += item.quantity;
          existing.revenue += lineRevenue;
        } else {
          productMap.set(item.productId, {
            productId: item.productId,
            sku: item.product?.sku ?? null,
            name: item.product?.name ?? item.productId,
            nameEn: item.product?.nameEn ?? null,
            quantitySold: item.quantity,
            revenue: lineRevenue,
          });
        }
      }
    }

    const productsSold = Array.from(productMap.values()).sort(
      (a, b) =>
        b.quantitySold - a.quantitySold ||
        b.revenue - a.revenue ||
        a.productId.localeCompare(b.productId),
    );

    return {
      branchId: targetBranchId ?? null,
      range: {
        from: fromKey,
        to: toKey,
      },
      summary: {
        totalOrders: orders.length,
        totalRevenue,
        totalItemsSold,
        paymentMethodBreakdown: paymentBreakdown,
      },
      productsSold,
    };
  }

  async createStockReport(
    dto: CreateStockReportDto,
    staffUserId: string,
    staffBranchId?: string | null,
  ) {
    if (!staffBranchId) {
      throw new ForbiddenException('Nhân viên chưa được gán vào chi nhánh nào');
    }

    if (dto.branchId && dto.branchId.trim() !== staffBranchId) {
      throw new ForbiddenException(
        'Nhân viên chỉ có quyền gửi báo cáo tồn kho cho chi nhánh của mình',
      );
    }

    const [branch, staff] = await Promise.all([
      this.prisma.branch.findUnique({
        where: { id: staffBranchId },
        select: { id: true, name: true, nameEn: true, region: true, address: true },
      }),
      this.prisma.user.findUnique({
        where: { id: staffUserId },
        select: { id: true, fullName: true, email: true, phone: true },
      }),
    ]);

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${staffBranchId}`,
      );
    }
    if (!staff) {
      throw new NotFoundException(
        `Không tìm thấy nhân viên với ID: ${staffUserId}`,
      );
    }

    const uniqueProductIds = Array.from(
      new Set(dto.items.map((it) => it.productId.trim())),
    );
    const products = await this.prisma.product.findMany({
      where: { id: { in: uniqueProductIds } },
      select: { id: true, sku: true, name: true, nameEn: true, storageType: true },
    });

    const productById = new Map(products.map((p) => [p.id, p]));
    const missingIds = uniqueProductIds.filter((id) => !productById.has(id));
    if (missingIds.length > 0) {
      throw new BadRequestException(
        `Sản phẩm không tồn tại trong hệ thống: ${missingIds.join(', ')}`,
      );
    }

    const enrichedItems = dto.items.map((item) => {
      const prod = productById.get(item.productId.trim())!;
      return {
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        nameEn: prod.nameEn,
        storageType: prod.storageType,
        remainingQty: item.remainingQty,
        restockQty: item.restockQty ?? 0,
        note: item.note?.trim() || null,
      };
    });

    const report = await this.prisma.stockReport.create({
      data: {
        branchId: staffBranchId,
        staffId: staffUserId,
        items: enrichedItems as Prisma.InputJsonValue,
        note: dto.note?.trim() || null,
        status: StockReportStatus.NEW,
      },
      include: {
        branch: {
          select: { id: true, name: true, nameEn: true, region: true, address: true },
        },
        staff: {
          select: { id: true, fullName: true, email: true, phone: true },
        },
      },
    });

    const createdAtDate =
      report.createdAt instanceof Date
        ? report.createdAt
        : new Date(report.createdAt ?? Date.now());

    await this.n8nService.emit('staff-stock-report', {
      event: 'staff-stock-report',
      reportId: report.id,
      status: report.status,
      createdAt: createdAtDate.toISOString(),
      createdAtFormatted: formatVietnamDateTime(createdAtDate),
      branch,
      staff,
      items: enrichedItems,
      note: report.note,
    });

    return report;
  }

  async listStockReports(
    query: QueryStockReportsDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const where: Prisma.StockReportWhereInput = {};

    if (userRole === Role.STAFF || userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException(
          userRole === Role.STAFF
            ? 'Nhân viên chưa được gán vào chi nhánh nào'
            : 'Quản lý chưa được gán vào chi nhánh nào',
        );
      }
      if (query.branchId && query.branchId.trim() !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xem báo cáo tồn kho thuộc chi nhánh của mình',
        );
      }
      where.branchId = userBranchId;
    } else if (query.branchId?.trim()) {
      where.branchId = query.branchId.trim();
    }

    if (query.status) {
      where.status = query.status;
    }

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const [total, data] = await Promise.all([
      this.prisma.stockReport.count({ where }),
      this.prisma.stockReport.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          branch: {
            select: { id: true, name: true, nameEn: true, region: true },
          },
          staff: {
            select: { id: true, fullName: true, email: true, phone: true },
          },
          readBy: {
            select: { id: true, fullName: true, email: true },
          },
        },
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async markStockReportAsRead(
    id: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const existing = await this.prisma.stockReport.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy báo cáo tồn kho với ID: ${id}`);
    }

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId || existing.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chỉ có quyền đánh dấu đã đọc báo cáo thuộc chi nhánh của mình',
        );
      }
    }

    return this.prisma.stockReport.update({
      where: { id },
      data: {
        status: StockReportStatus.READ,
        readAt: existing.readAt ?? new Date(),
        readById: existing.readById ?? userId,
      },
      include: {
        branch: {
          select: { id: true, name: true, nameEn: true, region: true },
        },
        staff: {
          select: { id: true, fullName: true, email: true, phone: true },
        },
        readBy: {
          select: { id: true, fullName: true, email: true },
        },
      },
    });
  }
}
