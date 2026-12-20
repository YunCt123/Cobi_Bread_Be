import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { BatchStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { QueryBatchesDto } from './dto/query-batches.dto.js';
import { CreateBatchDto } from './dto/create-batch.dto.js';
import { UpdateBatchDto } from './dto/update-batch.dto.js';
import { AvailabilityQueryDto } from './dto/availability-query.dto.js';
import { DisposeBatchDto } from './dto/dispose-batch.dto.js';

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeService: RealtimeService,
  ) {}

  /**
   * Đồng bộ nhất quán các lô AVAILABLE đã quá expiresAt sang EXPIRED
   * và phát realtime `inventory:updated` (action: 'expired') cho từng cặp chi nhánh/sản phẩm.
   */
  async syncExpiredBatches(branchId?: string): Promise<number> {
    const now = new Date();
    const expiredCandidates = await this.prisma.inventoryBatch.findMany({
      where: {
        status: BatchStatus.AVAILABLE,
        expiresAt: { lte: now },
        ...(branchId && { branchId }),
      },
      select: {
        id: true,
        branchId: true,
        productId: true,
      },
    });

    if (expiredCandidates.length === 0) {
      return 0;
    }

    const ids = expiredCandidates.map((b) => b.id);
    await this.prisma.inventoryBatch.updateMany({
      where: {
        id: { in: ids },
        status: BatchStatus.AVAILABLE,
      },
      data: {
        status: BatchStatus.EXPIRED,
      },
    });

    const emittedPairs = new Set<string>();
    for (const batch of expiredCandidates) {
      const key = `${batch.branchId}:${batch.productId}`;
      if (emittedPairs.has(key)) continue;
      emittedPairs.add(key);
      this.realtimeService.emitInventoryUpdated({
        branchId: batch.branchId,
        productId: batch.productId,
        action: 'expired',
      });
    }

    return expiredCandidates.length;
  }

  async findBatches(
    query: QueryBatchesDto,
    userRole?: Role,
    userBranchId?: string | null,
  ) {
    const baseWhere: Prisma.InventoryBatchWhereInput = {};

    // Ràng buộc chi nhánh theo quyền hạn
    if (userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF) {
      if (!userBranchId) {
        throw new ForbiddenException(
          userRole === Role.STAFF
            ? 'Nhân viên chưa được gán vào chi nhánh'
            : 'Quản lý chưa được gán vào chi nhánh',
        );
      }
      if (
        userRole === Role.STAFF &&
        query.branchId &&
        query.branchId !== userBranchId
      ) {
        throw new ForbiddenException(
          'Nhân viên chỉ có quyền xem tồn kho thuộc chi nhánh của mình',
        );
      }
      baseWhere.branchId = userBranchId;
    } else if (query.branchId) {
      baseWhere.branchId = query.branchId;
    }

    // Quét đồng bộ lô quá hạn sang EXPIRED trước khi đọc danh sách
    await this.syncExpiredBatches(
      typeof baseWhere.branchId === 'string' ? baseWhere.branchId : undefined,
    );

    const where: Prisma.InventoryBatchWhereInput = { ...baseWhere };

    if (query.productId) {
      where.productId = query.productId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.expiringWithinDays !== undefined) {
      const now = new Date();
      const targetDate = new Date(
        now.getTime() + query.expiringWithinDays * 24 * 60 * 60 * 1000,
      );
      where.status = BatchStatus.AVAILABLE;
      where.expiresAt = {
        lte: targetDate,
        gt: now, // Chưa hết hạn
      };
      where.quantity = { gt: 0 }; // Còn tồn kho
    }

    if (query.nearExpiryOnly) {
      where.status = BatchStatus.AVAILABLE;
      where.expiresAt = { lte: new Date(Date.now() + 48 * 60 * 60 * 1000) };
    }

    if (query.lowStockOnly) {
      where.status = BatchStatus.AVAILABLE;
      where.quantity = { lte: 15 };
    }

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { batchCode: { contains: search, mode: 'insensitive' } },
        { disposalReason: { contains: search, mode: 'insensitive' } },
        { product: { name: { contains: search, mode: 'insensitive' } } },
        { product: { nameEn: { contains: search, mode: 'insensitive' } } },
        { product: { sku: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const include = {
      product: {
        select: {
          id: true,
          name: true,
          nameEn: true,
          sku: true,
          storageType: true,
          price: true,
          quantity: true,
        },
      },
      branch: {
        select: {
          id: true,
          name: true,
          nameEn: true,
          city: true,
          region: true,
        },
      },
      receivedBy: {
        select: {
          id: true,
          fullName: true,
          email: true,
        },
      },
      disposedBy: {
        select: {
          id: true,
          fullName: true,
          email: true,
        },
      },
    } satisfies Prisma.InventoryBatchInclude;

    // Thứ tự FEFO nghiệp vụ: EXPIRED (cần hủy) -> IN_TRANSIT -> AVAILABLE -> DISPOSED,
    // trong cùng nhóm theo hạn dùng tăng dần. Prisma không sort theo thứ tự enum tùy biến
    // nên lấy cột nhẹ (id/status/expiresAt) để xếp rồi mới cắt trang.
    const priority = (status: BatchStatus) =>
      status === BatchStatus.EXPIRED
        ? 0
        : status === BatchStatus.IN_TRANSIT
          ? 1
          : status === BatchStatus.AVAILABLE
            ? 2
            : 3;

    const lightRows = await this.prisma.inventoryBatch.findMany({
      where,
      select: { id: true, status: true, expiresAt: true },
    });
    lightRows.sort((a, b) => {
      const diff = priority(a.status) - priority(b.status);
      return diff !== 0 ? diff : a.expiresAt.getTime() - b.expiresAt.getTime();
    });

    const isPaginated = query.page !== undefined || query.limit !== undefined;
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 10));
    const total = lightRows.length;
    const pageIds = isPaginated
      ? lightRows.slice((page - 1) * limit, page * limit).map((r) => r.id)
      : lightRows.map((r) => r.id);

    const rows = pageIds.length
      ? await this.prisma.inventoryBatch.findMany({
          where: { id: { in: pageIds } },
          include,
        })
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const data = pageIds
      .map((id) => byId.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    if (!isPaginated) {
      return data;
    }

    const now = Date.now();
    const [statusGroups, nearExpiry, urgent, lowStock] = await Promise.all([
      this.prisma.inventoryBatch.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...baseWhere,
          status: BatchStatus.AVAILABLE,
          expiresAt: { lte: new Date(now + 48 * 60 * 60 * 1000) },
        },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...baseWhere,
          status: BatchStatus.AVAILABLE,
          expiresAt: { lte: new Date(now + 24 * 60 * 60 * 1000) },
        },
      }),
      this.prisma.inventoryBatch.count({
        where: {
          ...baseWhere,
          status: BatchStatus.AVAILABLE,
          quantity: { lte: 15 },
        },
      }),
    ]);
    const countOf = (status: BatchStatus) =>
      statusGroups.find((g) => g.status === status)?._count._all ?? 0;

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        summary: {
          total: statusGroups.reduce((sum, g) => sum + g._count._all, 0),
          inTransit: countOf(BatchStatus.IN_TRANSIT),
          available: countOf(BatchStatus.AVAILABLE),
          expired: countOf(BatchStatus.EXPIRED),
          disposed: countOf(BatchStatus.DISPOSED),
          nearExpiry,
          urgent,
          lowStock,
        },
      },
    };
  }

  async createBatch(
    dto: CreateBatchDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId = dto.branchId?.trim();
    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán vào chi nhánh');
      }
      if (targetBranchId && targetBranchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền nhập lô hàng cho chi nhánh của mình',
        );
      }
      targetBranchId = userBranchId;
    }

    if (!targetBranchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }

    const manufacturedAt = new Date(dto.manufacturedAt);
    const expiresAt = new Date(dto.expiresAt);
    if (expiresAt <= manufacturedAt) {
      throw new BadRequestException(
        'Hạn sử dụng (expiresAt) phải lớn hơn ngày sản xuất (manufacturedAt)',
      );
    }

    const [branch, product] = await Promise.all([
      this.prisma.branch.findUnique({
        where: { id: targetBranchId },
      }),
      this.prisma.product.findUnique({
        where: { id: dto.productId },
      }),
    ]);

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
      );
    }

    if (!product) {
      throw new NotFoundException(
        `Không tìm thấy sản phẩm với ID: ${dto.productId}`,
      );
    }

    const created = await this.prisma.inventoryBatch.create({
      data: {
        branchId: targetBranchId,
        productId: dto.productId,
        batchCode: dto.batchCode.trim(),
        quantity: dto.quantity,
        status: dto.status ?? BatchStatus.AVAILABLE,
        manufacturedAt,
        expiresAt,
      },
      include: {
        product: true,
        branch: true,
      },
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: created.branchId,
      productId: created.productId,
      action: 'created',
    });

    return created;
  }

  async receiveBatch(
    id: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const existing = await this.prisma.inventoryBatch.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy lô hàng với ID: ${id}`);
    }

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId || existing.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xác nhận nhận hàng cho chi nhánh của mình',
        );
      }
    }

    if (existing.status === BatchStatus.AVAILABLE) {
      throw new BadRequestException(
        'Lô hàng này đã ở trạng thái AVAILABLE (đã xác nhận nhận hàng)',
      );
    }

    const updated = await this.prisma.inventoryBatch.update({
      where: { id },
      data: {
        status: BatchStatus.AVAILABLE,
        receivedAt: new Date(),
        receivedById: userId,
      },
      include: {
        product: true,
        branch: true,
        receivedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: updated.branchId,
      productId: updated.productId,
      action: 'received',
    });

    return updated;
  }

  async disposeBatch(
    id: string,
    dto: DisposeBatchDto,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const existing = await this.prisma.inventoryBatch.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy lô hàng với ID: ${id}`);
    }

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId || existing.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền xuất hủy lô hàng thuộc chi nhánh của mình',
        );
      }
    }

    const now = new Date();
    const effectiveStatus =
      existing.status === BatchStatus.AVAILABLE && existing.expiresAt <= now
        ? BatchStatus.EXPIRED
        : existing.status;

    if (effectiveStatus !== BatchStatus.EXPIRED) {
      if (effectiveStatus === BatchStatus.AVAILABLE) {
        throw new BadRequestException(
          'Không thể xuất hủy lô hàng chưa hết hạn (AVAILABLE)',
        );
      }
      if (effectiveStatus === BatchStatus.DISPOSED) {
        throw new BadRequestException(
          'Lô hàng này đã được xuất hủy (DISPOSED) trước đó',
        );
      }
      throw new BadRequestException(
        `Chỉ được xuất hủy lô hàng ở trạng thái EXPIRED (Trạng thái hiện tại: ${effectiveStatus})`,
      );
    }

    const updated = await this.prisma.inventoryBatch.update({
      where: { id },
      data: {
        status: BatchStatus.DISPOSED,
        disposedAt: now,
        disposedById: userId,
        disposalReason: dto.reason.trim(),
      },
      include: {
        product: true,
        branch: true,
        receivedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
        disposedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: updated.branchId,
      productId: updated.productId,
      action: 'disposed',
    });

    return updated;
  }

  async updateBatch(
    id: string,
    dto: UpdateBatchDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const existing = await this.prisma.inventoryBatch.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy lô hàng với ID: ${id}`);
    }

    if (
      userRole === Role.BRANCH_MANAGER &&
      existing.branchId !== userBranchId
    ) {
      throw new ForbiddenException(
        'Bạn chỉ có quyền cập nhật lô hàng thuộc chi nhánh của mình',
      );
    }

    const nextManufacturedAt = dto.manufacturedAt
      ? new Date(dto.manufacturedAt)
      : existing.manufacturedAt;
    const nextExpiresAt = dto.expiresAt
      ? new Date(dto.expiresAt)
      : existing.expiresAt;

    if (nextExpiresAt <= nextManufacturedAt) {
      throw new BadRequestException(
        'Hạn sử dụng (expiresAt) phải lớn hơn ngày sản xuất (manufacturedAt)',
      );
    }

    const updated = await this.prisma.inventoryBatch.update({
      where: { id },
      data: {
        ...(dto.quantity !== undefined && { quantity: dto.quantity }),
        ...(dto.manufacturedAt && { manufacturedAt: nextManufacturedAt }),
        ...(dto.expiresAt && { expiresAt: nextExpiresAt }),
      },
      include: {
        product: true,
        branch: true,
      },
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: updated.branchId,
      productId: updated.productId,
      action: 'updated',
    });

    return updated;
  }

  async removeBatch(
    id: string,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const existing = await this.prisma.inventoryBatch.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy lô hàng với ID: ${id}`);
    }

    if (
      userRole === Role.BRANCH_MANAGER &&
      existing.branchId !== userBranchId
    ) {
      throw new ForbiddenException(
        'Bạn chỉ có quyền xóa lô hàng thuộc chi nhánh của mình',
      );
    }

    await this.prisma.inventoryBatch.delete({
      where: { id },
    });

    this.realtimeService.emitInventoryUpdated({
      branchId: existing.branchId,
      productId: existing.productId,
      action: 'deleted',
    });

    return {
      deleted: true,
      id,
    };
  }

  async getAvailability(query: AvailabilityQueryDto) {
    const branchId = query.branchId?.trim();
    const productId = query.productId?.trim();

    if (!branchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }

    await this.syncExpiredBatches(branchId);

    const now = new Date();

    // Case 1: Có productId -> giữ nguyên response chi tiết từng lô FEFO (tương thích ngược)
    if (productId) {
      const [branch, product] = await Promise.all([
        this.prisma.branch.findUnique({ where: { id: branchId } }),
        this.prisma.product.findUnique({ where: { id: productId } }),
      ]);

      if (!branch) {
        throw new NotFoundException(
          `Không tìm thấy chi nhánh với ID: ${branchId}`,
        );
      }
      if (!product) {
        throw new NotFoundException(
          `Không tìm thấy sản phẩm với ID: ${productId}`,
        );
      }

      const batches = await this.prisma.inventoryBatch.findMany({
        where: {
          branchId,
          productId,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        orderBy: { expiresAt: 'asc' },
      });

      const totalAvailable = batches.reduce((sum, b) => sum + b.quantity, 0);

      return {
        branchId,
        branchName:
          query.lang === 'en' && branch.nameEn ? branch.nameEn : branch.name,
        productId,
        productName: product.name,
        sku: product.sku,
        productQuantity: product.quantity,
        totalAvailable,
        batchesCount: batches.length,
        earliestExpiry: batches[0]?.expiresAt ?? null,
        activeBatches: batches.map((b) => ({
          id: b.id,
          batchCode: b.batchCode,
          quantity: b.quantity,
          expiresAt: b.expiresAt,
        })),
      };
    }

    // Case 2: Chỉ có branchId (không có productId) -> dùng groupBy tổng hợp tồn kho AVAILABLE theo sản phẩm
    const branch = await this.prisma.branch.findUnique({
      where: { id: branchId },
    });
    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${branchId}`,
      );
    }

    const filterProductIds = query.productIds
      ? Array.from(
          new Set(
            query.productIds
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean),
          ),
        )
      : [];

    const grouped = await this.prisma.inventoryBatch.groupBy({
      by: ['productId'],
      where: {
        branchId,
        status: BatchStatus.AVAILABLE,
        quantity: { gt: 0 },
        expiresAt: { gt: now },
        ...(filterProductIds.length > 0 && {
          productId: { in: filterProductIds },
        }),
      },
      _sum: {
        quantity: true,
      },
      _count: {
        _all: true,
      },
      _min: {
        expiresAt: true,
      },
    });

    const groupedMap = new Map(
      grouped.map((row) => [
        row.productId,
        {
          availableQty: row._sum.quantity ?? 0,
          batchesCount: row._count._all,
          earliestExpiry: row._min.expiresAt ?? null,
        },
      ]),
    );

    const targetProductIds =
      filterProductIds.length > 0
        ? filterProductIds
        : grouped.map((row) => row.productId);

    const availabilityMap: Record<string, number> = {};
    const items = targetProductIds.map((pid) => {
      const entry = groupedMap.get(pid);
      const availableQty = entry?.availableQty ?? 0;
      availabilityMap[pid] = availableQty;

      return {
        productId: pid,
        availableQty,
        isOutOfStock: availableQty <= 0,
        batchesCount: entry?.batchesCount ?? 0,
        earliestExpiry: entry?.earliestExpiry ?? null,
      };
    });

    return {
      branchId: branch.id,
      branchName:
        query.lang === 'en' && branch.nameEn ? branch.nameEn : branch.name,
      region: branch.region,
      items,
      availabilityMap,
    };
  }

  async getAlerts(branchId?: string) {
    const targetBranchId =
      branchId && branchId.trim() !== '' && branchId.trim().toLowerCase() !== 'all'
        ? branchId.trim()
        : undefined;

    if (targetBranchId) {
      const branch = await this.prisma.branch.findUnique({
        where: { id: targetBranchId },
        select: { id: true },
      });
      if (!branch) {
        throw new NotFoundException(
          `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
        );
      }
    }

    await this.syncExpiredBatches(targetBranchId);

    const now = new Date();
    const twoDaysLater = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    const branchFilter: Prisma.InventoryBatchWhereInput = targetBranchId
      ? { branchId: targetBranchId }
      : {};

    const [expiringBatches, expiredBatches, lowStockProducts] =
      await Promise.all([
        this.prisma.inventoryBatch.findMany({
          where: {
            ...branchFilter,
            status: BatchStatus.AVAILABLE,
            quantity: { gt: 0 },
            expiresAt: {
              gt: now,
              lte: twoDaysLater,
            },
          },
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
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
        }),
        this.prisma.inventoryBatch.findMany({
          where: {
            ...branchFilter,
            status: BatchStatus.EXPIRED,
            quantity: { gt: 0 },
          },
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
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
        }),
        targetBranchId
          ? this.prisma.product
              .findMany({
                where: { isActive: true },
                select: {
                  id: true,
                  name: true,
                  nameEn: true,
                  sku: true,
                  storageType: true,
                  category: {
                    select: {
                      id: true,
                      name: true,
                      nameEn: true,
                    },
                  },
                  inventoryBatches: {
                    where: {
                      branchId: targetBranchId,
                      status: BatchStatus.AVAILABLE,
                      quantity: { gt: 0 },
                      expiresAt: { gt: now },
                    },
                    select: { quantity: true },
                  },
                },
                orderBy: { name: 'asc' },
              })
              .then((products) =>
                products
                  .map(({ inventoryBatches, ...p }) => ({
                    ...p,
                    quantity: inventoryBatches.reduce(
                      (sum, b) => sum + b.quantity,
                      0,
                    ),
                  }))
                  .filter((p) => p.quantity <= 10)
                  .sort((a, b) => a.quantity - b.quantity),
              )
          : this.prisma.product.findMany({
              where: {
                isActive: true,
                quantity: { lte: 10 },
              },
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
                quantity: true,
                storageType: true,
                category: {
                  select: {
                    id: true,
                    name: true,
                    nameEn: true,
                  },
                },
              },
              orderBy: { quantity: 'asc' },
            }),
      ]);

    return {
      generatedAt: now.toISOString(),
      expiringBatches,
      expiredBatches,
      lowStockProducts,
    };
  }
}
