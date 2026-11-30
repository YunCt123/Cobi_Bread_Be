import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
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
  ) {}

  async create(dto: CreateB2bRfqDto) {
    const rfq = await this.prisma.b2bRfq.create({
      data: {
        companyName: dto.companyName,
        contactName: dto.contactName,
        email: dto.email,
        phone: dto.phone,
        businessType: dto.businessType,
        expectedVolume: dto.expectedVolume,
        ...(dto.productInterests !== undefined && {
          productInterests: dto.productInterests as Prisma.InputJsonValue,
        }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
      },
    });

    await this.n8nService.emit('b2b-rfq', {
      event: 'b2b-rfq',
      rfqId: rfq.id,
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

    return rfq;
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
      throw new NotFoundException(`Không tìm thấy yêu cầu báo giá với ID: ${id}`);
    }

    return this.prisma.b2bRfq.update({
      where: { id },
      data: { status: dto.status },
    });
  }
}
