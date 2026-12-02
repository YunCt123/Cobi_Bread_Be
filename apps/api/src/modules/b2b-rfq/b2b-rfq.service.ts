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
      },
    });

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

    const where: Prisma.B2bRfqWhereInput = query.status
      ? { status: query.status }
      : {};

    const [data, total] = await Promise.all([
      this.prisma.b2bRfq.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.b2bRfq.count({ where }),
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
