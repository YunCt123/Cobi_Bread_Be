import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { B2bRfqStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  ApproveB2bRfqDto,
  CreateB2bRfqDto,
  QueryB2bRfqDto,
  UpdateB2bRfqStatusDto,
} from './dto/b2b-rfq.dto.js';

const TEMP_PASSWORD_VALID_DAYS = 7;
const TEMP_PASSWORD_TTL_MS = TEMP_PASSWORD_VALID_DAYS * 24 * 60 * 60 * 1000;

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

/**
 * Sinh mật khẩu tạm ngẫu nhiên mạnh (14 ký tự, bảo đảm có chữ hoa, chữ thường, chữ số và ký tự đặc biệt).
 * Dùng `crypto.randomInt` an toàn mật mã; KHÔNG BAO GIỜ ghi log hay trả mật khẩu trong response API.
 */
function generateStrongTempPassword(length = 14): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const special = '!@#$%&*';
  const all = upper + lower + digits + special;

  const chars = [
    upper[crypto.randomInt(upper.length)],
    lower[crypto.randomInt(lower.length)],
    digits[crypto.randomInt(digits.length)],
    special[crypto.randomInt(special.length)],
  ];

  while (chars.length < length) {
    chars.push(all[crypto.randomInt(all.length)]);
  }

  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

export interface B2bAccountProvisioningSummary {
  provisioned: boolean;
  action: 'CREATED' | 'UPGRADED_FROM_CUSTOMER' | 'ALREADY_PROVISIONED';
  userId: string | null;
  email: string;
  expiresAt: string | null;
}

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
      [B2bRfqStatus.NEW]: 0,
      [B2bRfqStatus.CONTACTED]: 0,
      [B2bRfqStatus.QUOTED]: 0,
      [B2bRfqStatus.WON]: 0,
      [B2bRfqStatus.COMPLETED]: 0,
      [B2bRfqStatus.LOST]: 0,
      [B2bRfqStatus.CANCELLED]: 0,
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

  private async provisionB2bAccountForRfq(rfq: {
    id: string;
    rfqCode: string;
    userId: string | null;
    companyName: string;
    contactName: string;
    email: string;
    phone: string;
    provisionedAt: Date | null;
  }): Promise<B2bAccountProvisioningSummary> {
    const normalizedEmail = rfq.email.trim().toLowerCase();

    if (rfq.provisionedAt) {
      return {
        provisioned: false,
        action: 'ALREADY_PROVISIONED',
        userId: rfq.userId,
        email: normalizedEmail,
        expiresAt: null,
      };
    }

    const now = new Date();
    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (existingUser) {
      if (
        existingUser.role === Role.ADMIN ||
        existingUser.role === Role.BRANCH_MANAGER ||
        existingUser.role === Role.STAFF
      ) {
        throw new ConflictException(
          `Email '${normalizedEmail}' đang thuộc tài khoản nhân sự nội bộ (${existingUser.role}), không thể chuyển thành tài khoản B2B`,
        );
      }

      if (existingUser.role === Role.B2B) {
        await this.prisma.b2bRfq.update({
          where: { id: rfq.id },
          data: {
            userId: existingUser.id,
            provisionedAt: now,
          },
        });

        return {
          provisioned: false,
          action: 'ALREADY_PROVISIONED',
          userId: existingUser.id,
          email: existingUser.email,
          expiresAt: existingUser.tempPasswordExpiresAt?.toISOString() ?? null,
        };
      }
    }

    const tempPassword = generateStrongTempPassword(14);
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(tempPassword, salt);
    const expiresAt = new Date(now.getTime() + TEMP_PASSWORD_TTL_MS);

    let provisionedUserId: string;
    let upgradedFromCustomer = false;

    if (existingUser && existingUser.role === Role.CUSTOMER) {
      upgradedFromCustomer = true;
      const upgraded = await this.prisma.user.update({
        where: { id: existingUser.id },
        data: {
          role: Role.B2B,
          passwordHash,
          mustChangePassword: true,
          tempPasswordExpiresAt: expiresAt,
          isActive: true,
          ...(existingUser.phone ? {} : { phone: rfq.phone.trim() }),
        },
        select: { id: true, email: true },
      });
      provisionedUserId = upgraded.id;
    } else {
      const created = await this.prisma.user.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          fullName: rfq.contactName.trim(),
          phone: rfq.phone.trim(),
          role: Role.B2B,
          isActive: true,
          mustChangePassword: true,
          tempPasswordExpiresAt: expiresAt,
        },
        select: { id: true, email: true },
      });
      provisionedUserId = created.id;
    }

    await this.prisma.b2bRfq.update({
      where: { id: rfq.id },
      data: {
        userId: provisionedUserId,
        provisionedAt: now,
      },
    });

    const frontendOrigin =
      process.env.FRONTEND_URL?.split(',')[0]?.trim().replace(/\/+$/, '') ||
      'http://localhost:3000';
    const loginUrl = `${frontendOrigin}/login`;

    await this.n8nService.emit('b2b-account-created', {
      event: 'b2b-account-created',
      rfqId: rfq.id,
      rfqCode: rfq.rfqCode,
      email: normalizedEmail,
      companyName: rfq.companyName,
      contactName: rfq.contactName,
      tempPassword,
      loginUrl,
      expiresAt: expiresAt.toISOString(),
      expiresAtFormatted: formatVietnamDateTime(expiresAt),
      validDays: TEMP_PASSWORD_VALID_DAYS,
      upgradedFromCustomer,
    });

    return {
      provisioned: true,
      action: upgradedFromCustomer ? 'UPGRADED_FROM_CUSTOMER' : 'CREATED',
      userId: provisionedUserId,
      email: normalizedEmail,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async updateStatus(id: string, dto: UpdateB2bRfqStatusDto) {
    const existing = await this.prisma.b2bRfq.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(
        `Không tìm thấy yêu cầu báo giá với ID: ${id}`,
      );
    }

    let b2bAccountProvisioning: B2bAccountProvisioningSummary | undefined;
    if (dto.status === B2bRfqStatus.WON) {
      b2bAccountProvisioning = await this.provisionB2bAccountForRfq({
        id: existing.id,
        rfqCode: existing.rfqCode,
        userId: existing.userId ?? null,
        companyName: existing.companyName,
        contactName: existing.contactName,
        email: existing.email,
        phone: existing.phone,
        provisionedAt: existing.provisionedAt ?? null,
      });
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

    if (b2bAccountProvisioning) {
      return {
        ...updated,
        b2bAccountProvisioning,
      };
    }

    return updated;
  }

  async approveRfq(id: string, dto: ApproveB2bRfqDto = {}) {
    return this.updateStatus(id, {
      status: B2bRfqStatus.WON,
      ...(dto.adminNote !== undefined && { adminNote: dto.adminNote }),
    });
  }
}
