import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { B2bRfqStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  CreateB2bRfqDto,
  QueryB2bRfqDto,
  UpdateB2bRfqStatusDto,
} from './dto/b2b-rfq.dto.js';

const RFQ_ITEMS_INCLUDE = {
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
          images: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.B2bRfqInclude;

@Injectable()
export class B2bRfqService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly n8nService: N8nService,
    private readonly realtimeService: RealtimeService,
  ) {}

  private generateRfqCode(): string {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    return `RFQ-${dateStr}-${randomSuffix}`;
  }

  async create(dto: CreateB2bRfqDto, userId?: string | null) {
    const mergedItemsMap = new Map<string, number | null>();

    if (dto.items && dto.items.length > 0) {
      for (const item of dto.items) {
        const pid = item.productId.trim();
        if (!pid) continue;
        const incomingQty =
          typeof item.quantity === 'number' ? item.quantity : null;

        if (mergedItemsMap.has(pid)) {
          const prev = mergedItemsMap.get(pid) ?? null;
          if (prev !== null && incomingQty !== null) {
            mergedItemsMap.set(pid, prev + incomingQty);
          } else {
            mergedItemsMap.set(pid, prev ?? incomingQty);
          }
        } else {
          mergedItemsMap.set(pid, incomingQty);
        }
      }

      const requestedIds = Array.from(mergedItemsMap.keys());
      const existingProducts = await this.prisma.product.findMany({
        where: { id: { in: requestedIds } },
        select: { id: true },
      });

      const foundIdSet = new Set(existingProducts.map((p) => p.id));
      const missingIds = requestedIds.filter((id) => !foundIdSet.has(id));
      if (missingIds.length > 0) {
        throw new BadRequestException(
          `Sản phẩm không tồn tại trong hệ thống: ${missingIds.join(', ')}`,
        );
      }
    }

    const itemsToCreate = Array.from(mergedItemsMap.entries()).map(
      ([productId, quantity]) => ({
        productId,
        quantity,
      }),
    );

    const rfqCode = this.generateRfqCode();

    const rfq = await this.prisma.b2bRfq.create({
      data: {
        rfqCode,
        userId: userId ?? null,
        companyName: dto.companyName.trim(),
        contactName: dto.contactName.trim(),
        email: dto.email.trim(),
        phone: dto.phone.trim(),
        businessType: dto.businessType,
        expectedVolume: dto.expectedVolume.trim(),
        productInterests: dto.productInterests ?? [],
        ...(dto.notes !== undefined && { notes: dto.notes.trim() }),
        ...(itemsToCreate.length > 0 && {
          items: {
            create: itemsToCreate,
          },
        }),
      },
      include: RFQ_ITEMS_INCLUDE,
    });

    const rfqItems = rfq.items ?? [];
    const productNames = rfqItems
      .map((it) => it.product?.name)
      .filter((name): name is string => Boolean(name));

    await this.n8nService.emit('b2b-rfq', {
      event: 'b2b-rfq',
      rfqId: rfq.id,
      rfqCode: rfq.rfqCode,
      userId: rfq.userId,
      companyName: rfq.companyName,
      contactName: rfq.contactName,
      email: rfq.email,
      phone: rfq.phone,
      businessType: rfq.businessType,
      expectedVolume: rfq.expectedVolume,
      productInterests: rfq.productInterests,
      productNames,
      items: rfqItems.map((it) => ({
        productId: it.productId,
        sku: it.product?.sku ?? null,
        name: it.product?.name ?? null,
        nameEn: it.product?.nameEn ?? null,
        quantity: it.quantity,
      })),
      notes: rfq.notes,
      status: rfq.status,
      createdAt: rfq.createdAt,
    });

    this.realtimeService.emitB2bCreated({
      rfqId: rfq.id,
      rfqCode: rfq.rfqCode,
      userId: rfq.userId ?? null,
    });

    return rfq;
  }

  async findMyRfqs(userId: string, email: string) {
    return this.prisma.b2bRfq.findMany({
      where: {
        OR: [
          { userId },
          {
            email: {
              equals: email.trim(),
              mode: 'insensitive',
            },
          },
        ],
      },
      include: RFQ_ITEMS_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
  }

  async trackRfq(code: string, email: string) {
    const rfq = await this.prisma.b2bRfq.findFirst({
      where: {
        rfqCode: {
          equals: code.trim(),
          mode: 'insensitive',
        },
        email: {
          equals: email.trim(),
          mode: 'insensitive',
        },
      },
      include: RFQ_ITEMS_INCLUDE,
    });

    if (!rfq) {
      throw new NotFoundException(
        'Không tìm thấy yêu cầu báo giá khớp với mã RFQ và email đã cung cấp',
      );
    }

    return rfq;
  }

  async cancelRfq(id: string, userId: string, userEmail: string) {
    const existing = await this.prisma.b2bRfq.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu báo giá với ID: ${id}`,
      );
    }

    const isOwner =
      (existing.userId !== null && existing.userId === userId) ||
      existing.email.toLowerCase() === userEmail.trim().toLowerCase();

    if (!isOwner) {
      throw new ForbiddenException(
        'Bạn không có quyền hủy yêu cầu báo giá này',
      );
    }

    if (existing.status !== B2bRfqStatus.NEW) {
      throw new BadRequestException(
        `Chỉ có thể hủy yêu cầu báo giá khi đang ở trạng thái NEW (Trạng thái hiện tại: ${existing.status})`,
      );
    }

    const updated = await this.prisma.b2bRfq.update({
      where: { id },
      data: { status: B2bRfqStatus.CANCELLED },
      include: RFQ_ITEMS_INCLUDE,
    });

    this.realtimeService.emitB2bUpdated({
      rfqId: updated.id,
      rfqCode: updated.rfqCode,
      status: updated.status,
      userId: updated.userId ?? null,
    });

    return updated;
  }

  async findAll(query: QueryB2bRfqDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const search = query.search?.trim();
    const searchWhere: Prisma.B2bRfqWhereInput = search
      ? {
          OR: [
            { rfqCode: { contains: search, mode: 'insensitive' } },
            { companyName: { contains: search, mode: 'insensitive' } },
            { contactName: { contains: search, mode: 'insensitive' } },
            { email: { contains: search, mode: 'insensitive' } },
            { phone: { contains: search, mode: 'insensitive' } },
            { expectedVolume: { contains: search, mode: 'insensitive' } },
            { adminNote: { contains: search, mode: 'insensitive' } },
            {
              items: {
                some: {
                  product: {
                    name: { contains: search, mode: 'insensitive' },
                  },
                },
              },
            },
          ],
        }
      : {};
    const where: Prisma.B2bRfqWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...searchWhere,
    };

    const [data, total, statusGroupRows] = await Promise.all([
      this.prisma.b2bRfq.findMany({
        where,
        include: RFQ_ITEMS_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.b2bRfq.count({ where }),
      this.prisma.b2bRfq.groupBy({
        by: ['status'],
        where: searchWhere,
        _count: { _all: true },
      }),
    ]);

    const statusCounts: Record<string, number> = {
      ALL: statusGroupRows.reduce((sum, g) => sum + g._count._all, 0),
    };
    for (const row of statusGroupRows) {
      statusCounts[row.status] = row._count._all;
    }

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        statusCounts,
      },
    };
  }

  async updateStatus(id: string, dto: UpdateB2bRfqStatusDto) {
    const existing = await this.prisma.b2bRfq.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu báo giá với ID: ${id}`,
      );
    }

    const updated = await this.prisma.b2bRfq.update({
      where: { id },
      data: {
        status: dto.status,
        ...(dto.adminNote !== undefined && {
          adminNote: dto.adminNote.trim(),
        }),
      },
      include: RFQ_ITEMS_INCLUDE,
    });

    this.realtimeService.emitB2bUpdated({
      rfqId: updated.id,
      rfqCode: updated.rfqCode,
      status: updated.status,
      userId: updated.userId ?? null,
    });

    return updated;
  }
}
