import { Injectable, ForbiddenException } from '@nestjs/common';
import {
  BatchStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
  StorageType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  AdminOverviewQueryDto,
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
    if (order.status === OrderStatus.CANCELLED) continue;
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
    const days = parseRangeDays(query.range);
    const now = new Date();
    const twoDaysLater = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    const { startDate, dateKeys } = buildDateBuckets(days, now);

    const [
      ordersInRange,
      visitsInRange,
      branches,
      categories,
      expiringSoonBatchesCount,
      expiredBatchesCount,
      pendingOrdersCount,
    ] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          createdAt: { gte: startDate },
        },
        include: {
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
          quantity: { gt: 0 },
          OR: [
            { status: BatchStatus.EXPIRED },
            { status: BatchStatus.AVAILABLE, expiresAt: { lte: now } },
          ],
        },
      }),
      this.prisma.order.count({
        where: {
          status: OrderStatus.PENDING,
        },
      }),
    ]);

    const validOrders = ordersInRange.filter(
      (o) => o.status !== OrderStatus.CANCELLED,
    );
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

    // Daily buckets theo giờ VN (Asia/Ho_Chi_Minh)
    const dailyMap = new Map<
      string,
      {
        revenue: number;
        paidRevenue: number;
        orders: number;
        completedOrders: number;
        visits: number;
      }
    >();
    for (const key of dateKeys) {
      dailyMap.set(key, {
        revenue: 0,
        paidRevenue: 0,
        orders: 0,
        completedOrders: 0,
        visits: 0,
      });
    }

    for (const order of ordersInRange) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        if (order.status !== OrderStatus.CANCELLED) {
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
        if (order.status !== OrderStatus.CANCELLED) {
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
      topProductsCriteria: TOP_PRODUCTS_CRITERIA,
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
    };
  }

  async getBranchOverview(
    query: BranchOverviewQueryDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId: string | undefined;

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chưa được gán vào chi nhánh nào',
        );
      }
      targetBranchId = userBranchId;
    } else if (query.branchId) {
      targetBranchId = query.branchId;
    }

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
      ordersInRange,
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

    const todayOrdersList = ordersInRange.filter(
      (o) => toDateKey(o.createdAt) === todayKey,
    );
    const todayOrders = todayOrdersList.length;
    const todayRevenue = todayOrdersList
      .filter((o) => o.status !== OrderStatus.CANCELLED)
      .reduce((sum, o) => sum + o.totalAmount, 0);

    const validOrders = ordersInRange.filter(
      (o) => o.status !== OrderStatus.CANCELLED,
    );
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

    // Daily revenueSeries theo giờ VN
    const dailyMap = new Map<
      string,
      {
        revenue: number;
        paidRevenue: number;
        orders: number;
        completedOrders: number;
      }
    >();
    for (const key of dateKeys) {
      dailyMap.set(key, {
        revenue: 0,
        paidRevenue: 0,
        orders: 0,
        completedOrders: 0,
      });
    }

    for (const order of ordersInRange) {
      const key = toDateKey(order.createdAt);
      const bucket = dailyMap.get(key);
      if (bucket) {
        bucket.orders += 1;
        if (order.status !== OrderStatus.CANCELLED) {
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

    return {
      range: query.range ?? '30d',
      topProductsCriteria: TOP_PRODUCTS_CRITERIA,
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
    };
  }
}
