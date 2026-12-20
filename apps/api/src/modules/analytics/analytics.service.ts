import {
  ForbiddenException,
  Injectable,
  NotFoundException,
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
import { inferOrderSource } from '../products/product-pricing.helper.js';
import {
  AdminOverviewQueryDto,
  type AnalyticsSourceFilter,
  BranchOverviewQueryDto,
  TrackVisitDto,
} from './dto/analytics.dto.js';

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Tiêu chí chuẩn hóa Top 5 sản phẩm bán chạy nhất:
 * - Loại bỏ hoàn toàn đơn CANCELLED.
 * - Chỉ tính các đơn đã hoàn tất (DELIVERED) hoặc đã thanh toán (status = PAID hoặc paymentStatus = PAID).
 * - Xếp hạng theo tổng số lượng bán giảm dần (quantitySold DESC), hòa xếp theo doanh thu (revenue DESC),
 *   tiếp theo productId ASC; giới hạn 5 sản phẩm.
 */
export const TOP_PRODUCTS_CRITERIA =
  'DELIVERED_OR_PAID_EXCLUDING_CANCELLED_BY_QUANTITY_DESC';

/**
 * Quy tắc tính doanh thu (Mục 6):
 * - Loại bỏ hoàn toàn đơn CANCELLED.
 * - Tính các đơn đã thanh toán (paymentStatus = PAID hoặc status = PAID / DELIVERED),
 *   cùng các đơn COD / PICKUP hợp lệ theo quy tắc vận hành hiện tại.
 * - Loại các đơn BANK_TRANSFER chưa thanh toán (UNPAID, chưa giao/nhận tại quầy) khỏi doanh thu.
 */
export const REVENUE_COUNTED_CRITERIA =
  'PAID_OR_DELIVERED_OR_ACTIVE_COD_PICKUP_EXCLUDING_CANCELLED_AND_UNPAID_BANK_TRANSFER';

export function isRevenueCountedOrder(order: {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod?: PaymentMethod | null;
  deliveryType?: DeliveryType | null;
}): boolean {
  if (order.status === OrderStatus.CANCELLED) {
    return false;
  }
  if (
    order.paymentStatus === PaymentStatus.PAID ||
    order.status === OrderStatus.PAID ||
    order.status === OrderStatus.DELIVERED
  ) {
    return true;
  }
  if (
    order.paymentMethod === PaymentMethod.COD ||
    order.deliveryType === DeliveryType.PICKUP
  ) {
    return true;
  }
  return false;
}

function mapFilterToOrderSource(
  filter?: AnalyticsSourceFilter,
): OrderSource | null {
  if (filter === 'retail') return OrderSource.RETAIL;
  if (filter === 'pos') return OrderSource.POS;
  if (filter === 'b2b') return OrderSource.B2B;
  return null;
}

function buildSourceBreakdown<
  T extends {
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    paymentMethod?: PaymentMethod | null;
    deliveryType?: DeliveryType | null;
    totalAmount: number;
    resolvedSource: OrderSource;
  },
>(orders: T[]) {
  const makeBucket = () => ({
    revenue: 0,
    paidRevenue: 0,
    orders: 0,
    completedOrders: 0,
  });
  const breakdown = {
    all: makeBucket(),
    retail: makeBucket(),
    pos: makeBucket(),
    b2b: makeBucket(),
  };

  for (const order of orders) {
    const key =
      order.resolvedSource === OrderSource.POS
        ? 'pos'
        : order.resolvedSource === OrderSource.B2B
          ? 'b2b'
          : 'retail';
    const target = breakdown[key];

    breakdown.all.orders += 1;
    target.orders += 1;

    if (order.status === OrderStatus.DELIVERED) {
      breakdown.all.completedOrders += 1;
      target.completedOrders += 1;
    }

    if (isRevenueCountedOrder(order)) {
      breakdown.all.revenue += order.totalAmount;
      target.revenue += order.totalAmount;
    }

    if (isEligibleForTopProducts(order)) {
      breakdown.all.paidRevenue += order.totalAmount;
      target.paidRevenue += order.totalAmount;
    }
  }

  return breakdown;
}

function isEligibleForTopProducts(order: {
  status: OrderStatus;
  paymentStatus: PaymentStatus;
}): boolean {
  if (order.status === OrderStatus.CANCELLED) {
    return false;
  }
  return (
    order.status === OrderStatus.DELIVERED ||
    order.status === OrderStatus.PAID ||
    order.paymentStatus === PaymentStatus.PAID
  );
}

function normalizeOptionalBranchId(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return null;
  return trimmed;
}

function computeGrowthPct(current: number, previous: number): number | null {
  if (previous <= 0) {
    return current > 0 ? 100 : 0;
  }
  return Number((((current - previous) / previous) * 100).toFixed(2));
}

function buildRecentOrdersSummary(
  orders: Array<{
    id: string;
    orderCode: string;
    resolvedSource: OrderSource;
    status: OrderStatus;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    deliveryType?: DeliveryType | null;
    totalAmount: number;
    branchId: string | null;
    shippingAddress?: unknown;
    user?: { fullName?: string | null } | null;
    createdAt: Date;
  }>,
  branchNameById: Map<string, string>,
  limit = 8,
) {
  return [...orders]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit)
    .map((o) => {
      const shipping = (o.shippingAddress ?? {}) as Record<string, unknown>;
      const customerName = String(
        shipping.recipientName ??
          shipping.fullName ??
          shipping.name ??
          o.user?.fullName ??
          'Khách lẻ',
      );
      return {
        id: o.id,
        orderCode: o.orderCode,
        source: o.resolvedSource,
        status: o.status,
        paymentMethod: o.paymentMethod,
        paymentStatus: o.paymentStatus,
        deliveryType: o.deliveryType ?? null,
        totalAmount: o.totalAmount,
        branchId: o.branchId,
        branchName: o.branchId ? (branchNameById.get(o.branchId) ?? null) : null,
        customerName,
        createdAt: o.createdAt,
      };
    });
}

function parseRangeDays(range?: string): number {
  if (range === '7d') return 7;
  if (range === '90d') return 90;
  return 30;
}

function toDateKey(date: Date): string {
  return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

function buildDateBuckets(
  days: number,
  now: Date,
): {
  startDate: Date;
  dateKeys: string[];
} {
  const dayMs = 24 * 60 * 60 * 1000;
  const vnNow = new Date(now.getTime() + VN_OFFSET_MS);
  const vnTodayStartUtc = new Date(
    Date.UTC(
      vnNow.getUTCFullYear(),
      vnNow.getUTCMonth(),
      vnNow.getUTCDate(),
    ) - VN_OFFSET_MS,
  );
  const startDate = new Date(vnTodayStartUtc.getTime() - (days - 1) * dayMs);

  const dateKeys: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(startDate.getTime() + i * dayMs);
    dateKeys.push(toDateKey(d));
  }

  return { startDate, dateKeys };
}

function buildOrderStatusBreakdown(
  orders: Array<{ status: OrderStatus; totalAmount: number }>,
) {
  const allStatuses: OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.PAID,
    OrderStatus.CONFIRMED,
    OrderStatus.PROCESSING,
    OrderStatus.SHIPPING,
    OrderStatus.DELIVERED,
    OrderStatus.CANCELLED,
  ];
  const map = new Map<OrderStatus, { count: number; revenue: number }>();
  for (const st of allStatuses) {
    map.set(st, { count: 0, revenue: 0 });
  }
  for (const order of orders) {
    const entry = map.get(order.status);
    if (entry) {
      entry.count += 1;
      entry.revenue += order.totalAmount;
    }
  }
  return allStatuses.map((status) => ({
    status,
    count: map.get(status)!.count,
    revenue: map.get(status)!.revenue,
  }));
}

function buildPaymentMethodBreakdown(
  orders: Array<{
    status: OrderStatus;
    paymentMethod: PaymentMethod;
    totalAmount: number;
  }>,
) {
  const allMethods: PaymentMethod[] = [
    PaymentMethod.COD,
    PaymentMethod.BANK_TRANSFER,
  ];
  const map = new Map<PaymentMethod, { count: number; revenue: number }>();
  for (const pm of allMethods) {
    map.set(pm, { count: 0, revenue: 0 });
  }
  for (const order of orders) {
    if (!isRevenueCountedOrder(order as any)) continue;
    const entry = map.get(order.paymentMethod);
    if (entry) {
      entry.count += 1;
      entry.revenue += order.totalAmount;
    }
  }
  return allMethods.map((paymentMethod) => ({
    paymentMethod,
    count: map.get(paymentMethod)!.count,
    revenue: map.get(paymentMethod)!.revenue,
  }));
}

function aggregateTopProducts(
  orders: Array<{
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    items: Array<{
      quantity: number;
      unitPrice: number;
      product: {
        id: string;
        sku: string;
        name: string;
        nameEn: string | null;
        images: unknown;
      } | null;
    }>;
  }>,
) {
  const productStatsMap = new Map<
    string,
    {
      productId: string;
      sku: string;
      name: string;
      nameEn: string | null;
      image: string | null;
      images: unknown[];
      quantitySold: number;
      revenue: number;
    }
  >();

  for (const order of orders) {
    if (!isEligibleForTopProducts(order)) continue;

    for (const item of order.items) {
      const prod = item.product;
      if (!prod) continue;
      const lineRevenue = item.quantity * item.unitPrice;
      const existing = productStatsMap.get(prod.id);

      if (existing) {
        existing.quantitySold += item.quantity;
        existing.revenue += lineRevenue;
      } else {
        const imgs = Array.isArray(prod.images) ? prod.images : [];
        productStatsMap.set(prod.id, {
          productId: prod.id,
          sku: prod.sku,
          name: prod.name,
          nameEn: prod.nameEn,
          image: (imgs[0] as string) ?? null,
          images: imgs,
          quantitySold: item.quantity,
          revenue: lineRevenue,
        });
      }
    }
  }

  return Array.from(productStatsMap.values())
    .sort(
      (a, b) =>
        b.quantitySold - a.quantitySold ||
        b.revenue - a.revenue ||
        a.productId.localeCompare(b.productId),
    )
    .slice(0, 5);
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async trackVisit(dto: TrackVisitDto) {
    return this.prisma.trafficLog.create({
      data: {
        path: dto.path.trim(),
        sessionId: dto.sessionId?.trim() || null,
      },
    });
  }

  async getAdminOverview(query: AdminOverviewQueryDto) {
    const sourceFilter: AnalyticsSourceFilter = query.source ?? 'all';
    const requiredOrderSource = mapFilterToOrderSource(sourceFilter);
    const targetBranchId = normalizeOptionalBranchId(query.branchId);
    const days = parseRangeDays(query.range);
    const dayMs = 24 * 60 * 60 * 1000;
    const now = new Date();
    const twoDaysLater = new Date(now.getTime() + 2 * dayMs);
    const { startDate, dateKeys } = buildDateBuckets(days, now);
    const prevStartDate = new Date(startDate.getTime() - days * dayMs);

    const branchBatchWhere: Prisma.InventoryBatchWhereInput = {
      ...(targetBranchId && { branchId: targetBranchId }),
    };
    const branchOrderCountWhere: Prisma.OrderWhereInput = {
      ...(targetBranchId && { branchId: targetBranchId }),
      ...(requiredOrderSource && { source: requiredOrderSource }),
    };

    const [
      fetchedOrdersTwoPeriods,
      visitsInRange,
      branches,
      categories,
      expiringSoonBatchesCount,
      expiredBatchesCount,
      pendingOrdersCount,
      alertBatchesRaw,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          ...(targetBranchId && { branchId: targetBranchId }),
          createdAt: { gte: prevStartDate },
        },
        include: {
          user: {
            select: {
              fullName: true,
              role: true,
            },
          },
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  sku: true,
                  name: true,
                  nameEn: true,
                  images: true,
                  categoryId: true,
                  category: {
                    select: {
                      id: true,
                      name: true,
                      nameEn: true,
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.trafficLog.findMany({
        where: {
          createdAt: { gte: startDate },
        },
        select: {
          createdAt: true,
        },
      }),
      this.prisma.branch.findMany({
        orderBy: { name: 'asc' },
      }),
      this.prisma.category.findMany({
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...branchBatchWhere,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: {
            gt: now,
            lte: twoDaysLater,
          },
        },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...branchBatchWhere,
          quantity: { gt: 0 },
          OR: [
            { status: BatchStatus.EXPIRED },
            { status: BatchStatus.AVAILABLE, expiresAt: { lte: now } },
          ],
        },
      }),
      this.prisma.order.count({
        where: {
          ...branchOrderCountWhere,
          status: OrderStatus.PENDING,
        },
      }),
      Promise.resolve(
        this.prisma.inventoryBatch.findMany?.({
          where: {
            ...branchBatchWhere,
            quantity: { gt: 0 },
            OR: [
              {
                status: BatchStatus.AVAILABLE,
                expiresAt: { lte: twoDaysLater },
              },
              { status: BatchStatus.EXPIRED },
            ],
          },
          include: {
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                nameEn: true,
                storageType: true,
              },
            },
            branch: {
              select: {
                id: true,
                name: true,
                nameEn: true,
              },
            },
          },
          orderBy: { expiresAt: 'asc' },
          take: 20,
        }),
      ).then((rows) => rows ?? []),
    ]);

    let selectedBranch: {
      id: string;
      name: string;
      nameEn: string | null;
      region: string;
    } | null = null;
    if (targetBranchId) {
      const found = branches.find((b) => b.id === targetBranchId);
      if (!found) {
        throw new NotFoundException(
          `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
        );
      }
      selectedBranch = {
        id: found.id,
        name: found.name,
        nameEn: found.nameEn,
        region: found.region,
      };
    }

    const branchNameById = new Map(branches.map((b) => [b.id, b.name]));

    const rawOrdersInRange = fetchedOrdersTwoPeriods.filter(
      (o) => o.createdAt >= startDate,
    );
    const rawOrdersPrevPeriod = fetchedOrdersTwoPeriods.filter(
      (o) => o.createdAt >= prevStartDate && o.createdAt < startDate,
    );

    const allOrdersWithSource = rawOrdersInRange.map((o) => ({
      ...o,
      resolvedSource: inferOrderSource({
        source: (o as any).source,
        staffId: (o as any).staffId,
        userRole: (o as any).user?.role,
      }),
    }));

    const sourceBreakdown = buildSourceBreakdown(allOrdersWithSource);
    const ordersInRange = requiredOrderSource
      ? allOrdersWithSource.filter(
          (o) => o.resolvedSource === requiredOrderSource,
        )
      : allOrdersWithSource;

    const validOrders = ordersInRange.filter((o) => isRevenueCountedOrder(o));
    const completedOrdersCount = ordersInRange.filter(
      (o) => o.status === OrderStatus.DELIVERED,
    ).length;
    const cancelledOrdersCount = ordersInRange.filter(
      (o) => o.status === OrderStatus.CANCELLED,
    ).length;
    const paidOrdersCount = ordersInRange.filter((o) =>
      isEligibleForTopProducts(o),
    ).length;

    const totalRevenue = validOrders.reduce(
      (sum, o) => sum + o.totalAmount,
      0,
    );
    const totalOrders = ordersInRange.length;
    const averageOrderValue =
      validOrders.length > 0
        ? Math.round(totalRevenue / validOrders.length)
        : 0;
    const totalVisits = visitsInRange.length;
    const conversionRate =
      totalVisits > 0
        ? Number(((totalOrders / totalVisits) * 100).toFixed(2))
        : 0;

    const prevOrdersWithSource = rawOrdersPrevPeriod
      .map((o) => ({
        ...o,
        resolvedSource: inferOrderSource({
          source: (o as any).source,
          staffId: (o as any).staffId,
          userRole: (o as any).user?.role,
        }),
      }))
      .filter((o) =>
        requiredOrderSource ? o.resolvedSource === requiredOrderSource : true,
      );
    const prevValidOrders = prevOrdersWithSource.filter((o) =>
      isRevenueCountedOrder(o),
    );
    const previousRevenue = prevValidOrders.reduce(
      (sum, o) => sum + o.totalAmount,
      0,
    );
    const previousOrders = prevOrdersWithSource.length;
    const periodComparison = {
      currentRevenue: totalRevenue,
      previousRevenue,
      revenueGrowthPct: computeGrowthPct(totalRevenue, previousRevenue),
      currentOrders: totalOrders,
      previousOrders,
      ordersGrowthPct: computeGrowthPct(totalOrders, previousOrders),
    };

    const recentOrders = buildRecentOrdersSummary(
      ordersInRange as any,
      branchNameById,
      8,
    );
    const inventoryAlerts = {
      expiringSoonBatches: alertBatchesRaw.filter(
        (b: any) =>
          b.status === BatchStatus.AVAILABLE && new Date(b.expiresAt) > now,
      ),
      expiredBatches: alertBatchesRaw.filter(
        (b: any) =>
          b.status === BatchStatus.EXPIRED || new Date(b.expiresAt) <= now,
      ),
    };

    // Daily buckets theo giờ VN (Asia/Ho_Chi_Minh), kèm số liệu tách nguồn cho biểu đồ chồng lớp
    const dailyMap = new Map<
      string,
      {
        revenue: number;
        paidRevenue: number;
        orders: number;
        completedOrders: number;
        visits: number;
        retailRevenue: number;
        posRevenue: number;
        b2bRevenue: number;
        retailOrders: number;
        posOrders: number;
        b2bOrders: number;
      }
    >();
    for (const key of dateKeys) {
      dailyMap.set(key, {
        revenue: 0,
        paidRevenue: 0,
        orders: 0,
        completedOrders: 0,
        visits: 0,
        retailRevenue: 0,
        posRevenue: 0,
        b2bRevenue: 0,
        retailOrders: 0,
        posOrders: 0,
        b2bOrders: 0,
      });
    }

    for (const order of allOrdersWithSource) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (!bucket) continue;

      const counted = isRevenueCountedOrder(order);
      if (order.resolvedSource === OrderSource.POS) {
        bucket.posOrders += 1;
        if (counted) bucket.posRevenue += order.totalAmount;
      } else if (order.resolvedSource === OrderSource.B2B) {
        bucket.b2bOrders += 1;
        if (counted) bucket.b2bRevenue += order.totalAmount;
      } else {
        bucket.retailOrders += 1;
        if (counted) bucket.retailRevenue += order.totalAmount;
      }
    }

    for (const order of ordersInRange) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        if (isRevenueCountedOrder(order)) {
          bucket.revenue += order.totalAmount;
        }
        if (order.status === OrderStatus.DELIVERED) {
          bucket.completedOrders += 1;
        }
        if (isEligibleForTopProducts(order)) {
          bucket.paidRevenue += order.totalAmount;
        }
      }
    }

    for (const visit of visitsInRange) {
      const key = toDateKey(visit.createdAt);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.visits += 1;
      }
    }

    const revenueSeries = dateKeys.map((date) => {
      const b = dailyMap.get(date)!;
      return {
        date,
        revenue: b.revenue,
        paidRevenue: b.paidRevenue,
        orders: b.orders,
        completedOrders: b.completedOrders,
        retailRevenue: b.retailRevenue,
        posRevenue: b.posRevenue,
        b2bRevenue: b.b2bRevenue,
        retailOrders: b.retailOrders,
        posOrders: b.posOrders,
        b2bOrders: b.b2bOrders,
      };
    });

    const trafficSeries = dateKeys.map((date) => {
      const b = dailyMap.get(date)!;
      return {
        date,
        visits: b.visits,
        orders: b.orders,
      };
    });

    // Branch comparison
    const branchStatsMap = new Map<
      string,
      { revenue: number; orders: number }
    >();
    for (const b of branches) {
      branchStatsMap.set(b.id, { revenue: 0, orders: 0 });
    }

    for (const order of ordersInRange) {
      if (!order.branchId) continue;
      const stat = branchStatsMap.get(order.branchId);
      if (stat) {
        stat.orders += 1;
        if (isRevenueCountedOrder(order)) {
          stat.revenue += order.totalAmount;
        }
      }
    }

    const branchComparison = branches.map((b) => {
      const stat = branchStatsMap.get(b.id) ?? { revenue: 0, orders: 0 };
      return {
        branchId: b.id,
        branchName: b.name,
        branchNameEn: b.nameEn,
        region: b.region,
        revenue: stat.revenue,
        orders: stat.orders,
      };
    });

    // Category breakdown (từ các đơn không bị hủy)
    const categoryStatsMap = new Map<
      string,
      {
        categoryId: string;
        categoryName: string;
        categoryNameEn: string | null;
        revenue: number;
        quantitySold: number;
      }
    >();
    for (const cat of categories) {
      categoryStatsMap.set(cat.id, {
        categoryId: cat.id,
        categoryName: cat.name,
        categoryNameEn: cat.nameEn,
        revenue: 0,
        quantitySold: 0,
      });
    }

    for (const order of validOrders) {
      for (const item of order.items) {
        const prod = item.product;
        if (!prod) continue;
        const catStat = categoryStatsMap.get(prod.categoryId);
        if (catStat) {
          catStat.revenue += item.quantity * item.unitPrice;
          catStat.quantitySold += item.quantity;
        }
      }
    }

    const categoryBreakdown = Array.from(categoryStatsMap.values()).sort(
      (a, b) => b.revenue - a.revenue,
    );

    // Top 5 sản phẩm bán chạy chuẩn hóa (BE-4)
    const topProducts = aggregateTopProducts(ordersInRange);
    const orderStatusBreakdown = buildOrderStatusBreakdown(ordersInRange);
    const paymentMethodBreakdown = buildPaymentMethodBreakdown(ordersInRange);

    return {
      range: query.range ?? '30d',
      branchId: targetBranchId ?? null,
      selectedBranch,
      branchName: selectedBranch?.name ?? 'Tất cả chi nhánh',
      branchNameEn: selectedBranch?.nameEn ?? 'All Branches',
      sourceFilter,
      visitsScope: 'global' as const,
      revenueCriteria: REVENUE_COUNTED_CRITERIA,
      topProductsCriteria: TOP_PRODUCTS_CRITERIA,
      sourceBreakdown,
      periodComparison,
      kpis: {
        totalRevenue,
        totalOrders,
        completedOrdersCount,
        paidOrdersCount,
        cancelledOrdersCount,
        averageOrderValue,
        totalVisits,
        conversionRate,
        expiringSoonBatchesCount,
        expiredBatchesCount,
        pendingOrdersCount,
      },
      revenueSeries,
      trafficSeries,
      branchComparison,
      categoryBreakdown,
      orderStatusBreakdown,
      paymentMethodBreakdown,
      topProducts,
      recentOrders,
      inventoryAlerts,
    };
  }

  async getBranchOverview(
    query: BranchOverviewQueryDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId: string | undefined;

    const requestedBranchId = normalizeOptionalBranchId(query.branchId);

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chưa được gán vào chi nhánh nào',
        );
      }
      if (requestedBranchId && requestedBranchId !== userBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chỉ có quyền xem thống kê thuộc chi nhánh của mình',
        );
      }
      targetBranchId = userBranchId;
    } else if (userRole !== Role.ADMIN) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập thống kê vận hành chi nhánh',
      );
    } else if (requestedBranchId) {
      targetBranchId = requestedBranchId;
    }

    const sourceFilter: AnalyticsSourceFilter = query.source ?? 'all';
    const requiredOrderSource = mapFilterToOrderSource(sourceFilter);
    const days = parseRangeDays(query.range);
    const now = new Date();
    const twoDaysLater = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    const todayKey = toDateKey(now);
    const { startDate, dateKeys } = buildDateBuckets(days, now);

    const branchOrderWhere: Prisma.OrderWhereInput = {
      ...(targetBranchId && { branchId: targetBranchId }),
    };

    const branchBatchWhere: Prisma.InventoryBatchWhereInput = {
      ...(targetBranchId && { branchId: targetBranchId }),
    };

    const [
      rawOrdersInRange,
      pendingOrdersCount,
      shippingOrdersCount,
      expiringSoonBatchesCount,
      expiredBatchesCount,
      activeBatches,
      branchInfo,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          ...branchOrderWhere,
          createdAt: { gte: startDate },
        },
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
                  sku: true,
                  name: true,
                  nameEn: true,
                  storageType: true,
                  images: true,
                },
              },
            },
          },
        },
      }),
      this.prisma.order.count({
        where: {
          ...branchOrderWhere,
          status: OrderStatus.PENDING,
        },
      }),
      this.prisma.order.count({
        where: {
          ...branchOrderWhere,
          status: OrderStatus.SHIPPING,
        },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...branchBatchWhere,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: {
            gt: now,
            lte: twoDaysLater,
          },
        },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...branchBatchWhere,
          quantity: { gt: 0 },
          OR: [
            { status: BatchStatus.EXPIRED },
            { status: BatchStatus.AVAILABLE, expiresAt: { lte: now } },
          ],
        },
      }),
      this.prisma.inventoryBatch.findMany({
        where: {
          ...branchBatchWhere,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        include: {
          product: {
            select: {
              storageType: true,
            },
          },
        },
      }),
      targetBranchId
        ? this.prisma.branch.findUnique({ where: { id: targetBranchId } })
        : Promise.resolve(null),
    ]);

    if (targetBranchId && !branchInfo) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
      );
    }

    const allOrdersWithSource = rawOrdersInRange.map((o) => ({
      ...o,
      resolvedSource: inferOrderSource({
        source: (o as any).source,
        staffId: (o as any).staffId,
        userRole: (o as any).user?.role,
      }),
    }));
    const sourceBreakdown = buildSourceBreakdown(allOrdersWithSource);
    const ordersInRange = requiredOrderSource
      ? allOrdersWithSource.filter(
          (o) => o.resolvedSource === requiredOrderSource,
        )
      : allOrdersWithSource;

    const todayOrdersList = ordersInRange.filter(
      (o) => toDateKey(o.createdAt) === todayKey,
    );
    const todayOrders = todayOrdersList.length;
    const todayRevenue = todayOrdersList
      .filter((o) => isRevenueCountedOrder(o))
      .reduce((sum, o) => sum + o.totalAmount, 0);

    const validOrders = ordersInRange.filter((o) => isRevenueCountedOrder(o));
    const totalRevenue = validOrders.reduce((sum, o) => sum + o.totalAmount, 0);
    const totalOrders = ordersInRange.length;
    const completedOrdersCount = ordersInRange.filter(
      (o) => o.status === OrderStatus.DELIVERED,
    ).length;
    const cancelledOrdersCount = ordersInRange.filter(
      (o) => o.status === OrderStatus.CANCELLED,
    ).length;
    const paidOrdersCount = ordersInRange.filter((o) =>
      isEligibleForTopProducts(o),
    ).length;

    // Daily revenueSeries theo giờ VN, kèm dữ liệu tách nguồn cho biểu đồ chồng lớp
    const dailyMap = new Map<
      string,
      {
        revenue: number;
        paidRevenue: number;
        orders: number;
        completedOrders: number;
        retailRevenue: number;
        posRevenue: number;
        b2bRevenue: number;
        retailOrders: number;
        posOrders: number;
        b2bOrders: number;
      }
    >();
    for (const key of dateKeys) {
      dailyMap.set(key, {
        revenue: 0,
        paidRevenue: 0,
        orders: 0,
        completedOrders: 0,
        retailRevenue: 0,
        posRevenue: 0,
        b2bRevenue: 0,
        retailOrders: 0,
        posOrders: 0,
        b2bOrders: 0,
      });
    }

    for (const order of allOrdersWithSource) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (!bucket) continue;

      const counted = isRevenueCountedOrder(order);
      if (order.resolvedSource === OrderSource.POS) {
        bucket.posOrders += 1;
        if (counted) bucket.posRevenue += order.totalAmount;
      } else if (order.resolvedSource === OrderSource.B2B) {
        bucket.b2bOrders += 1;
        if (counted) bucket.b2bRevenue += order.totalAmount;
      } else {
        bucket.retailOrders += 1;
        if (counted) bucket.retailRevenue += order.totalAmount;
      }
    }

    for (const order of ordersInRange) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        if (isRevenueCountedOrder(order)) {
          bucket.revenue += order.totalAmount;
        }
        if (order.status === OrderStatus.DELIVERED) {
          bucket.completedOrders += 1;
        }
        if (isEligibleForTopProducts(order)) {
          bucket.paidRevenue += order.totalAmount;
        }
      }
    }

    const revenueSeries = dateKeys.map((date) => {
      const b = dailyMap.get(date)!;
      return {
        date,
        revenue: b.revenue,
        paidRevenue: b.paidRevenue,
        orders: b.orders,
        completedOrders: b.completedOrders,
        retailRevenue: b.retailRevenue,
        posRevenue: b.posRevenue,
        b2bRevenue: b.b2bRevenue,
        retailOrders: b.retailOrders,
        posOrders: b.posOrders,
        b2bOrders: b.b2bOrders,
      };
    });

    // StorageType breakdown (FRESH vs FROZEN vs AMBIENT — chỉ tính lô AVAILABLE còn hạn)
    const storageMap = new Map<
      StorageType,
      {
        storageType: StorageType;
        revenue: number;
        quantitySold: number;
        stockQuantity: number;
      }
    >([
      [
        StorageType.FRESH,
        {
          storageType: StorageType.FRESH,
          revenue: 0,
          quantitySold: 0,
          stockQuantity: 0,
        },
      ],
      [
        StorageType.FROZEN,
        {
          storageType: StorageType.FROZEN,
          revenue: 0,
          quantitySold: 0,
          stockQuantity: 0,
        },
      ],
      [
        StorageType.AMBIENT,
        {
          storageType: StorageType.AMBIENT,
          revenue: 0,
          quantitySold: 0,
          stockQuantity: 0,
        },
      ],
    ]);

    for (const batch of activeBatches) {
      const st = batch.product?.storageType;
      if (st && storageMap.has(st)) {
        storageMap.get(st)!.stockQuantity += batch.quantity;
      }
    }

    for (const order of validOrders) {
      for (const item of order.items) {
        const prod = item.product;
        if (!prod) continue;
        const stStat = storageMap.get(prod.storageType);
        if (stStat) {
          stStat.revenue += item.quantity * item.unitPrice;
          stStat.quantitySold += item.quantity;
        }
      }
    }

    const storageTypeBreakdown = Array.from(storageMap.values());
    const topProducts = aggregateTopProducts(ordersInRange);
    const orderStatusBreakdown = buildOrderStatusBreakdown(ordersInRange);
    const paymentMethodBreakdown = buildPaymentMethodBreakdown(ordersInRange);

    const branchNameMap = new Map<string, string>(
      branchInfo ? [[branchInfo.id, branchInfo.name]] : [],
    );
    const recentOrders = buildRecentOrdersSummary(
      ordersInRange as any,
      branchNameMap,
      8,
    );

    return {
      range: query.range ?? '30d',
      sourceFilter,
      revenueCriteria: REVENUE_COUNTED_CRITERIA,
      topProductsCriteria: TOP_PRODUCTS_CRITERIA,
      sourceBreakdown,
      branchId: targetBranchId ?? null,
      branchName: branchInfo?.name ?? 'Tất cả chi nhánh',
      branchNameEn: branchInfo?.nameEn ?? 'All Branches',
      kpis: {
        todayRevenue,
        todayOrders,
        totalRevenue,
        totalOrders,
        completedOrdersCount,
        paidOrdersCount,
        cancelledOrdersCount,
        pendingOrdersCount,
        shippingOrdersCount,
        expiringSoonBatchesCount,
        expiredBatchesCount,
      },
      revenueSeries,
      storageTypeBreakdown,
      orderStatusBreakdown,
      paymentMethodBreakdown,
      topProducts,
      recentOrders,
    };
  }
}
