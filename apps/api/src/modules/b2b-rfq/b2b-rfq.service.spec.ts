import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { B2bRfqStatus, BusinessType } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { B2bRfqService } from './b2b-rfq.service.js';
import { CreateB2bRfqDto, UpdateB2bRfqStatusDto } from './dto/b2b-rfq.dto.js';

describe('B2bRfqService & DTO Contract', () => {
  let service: B2bRfqService;
  let prismaMock: {
    b2bRfq: {
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let n8nMock: { emit: ReturnType<typeof vi.fn> };
  let realtimeMock: {
    emitB2bCreated: ReturnType<typeof vi.fn>;
    emitB2bUpdated: ReturnType<typeof vi.fn>;
  };

  const sampleRfq = {
    id: 'rfq-1',
    rfqCode: 'RFQ-20261130-4521',
    userId: 'user-b2b-1',
    companyName: 'Sunrise Cafe',
    contactName: 'Trần B',
    email: 'b@sunrise.vn',
    phone: '0909999888',
    businessType: BusinessType.CAFE,
    expectedVolume: '300 bánh/ngày',
    productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
    notes: 'Giao lúc 6h',
    adminNote: null as string | null,
    status: B2bRfqStatus.NEW,
    createdAt: new Date('2026-11-30T08:00:00.000Z'),
    updatedAt: new Date('2026-11-30T08:00:00.000Z'),
  };

  beforeEach(() => {
    prismaMock = {
      b2bRfq: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    realtimeMock = {
      emitB2bCreated: vi.fn(),
      emitB2bUpdated: vi.fn(),
    };
    service = new B2bRfqService(
      prismaMock as any,
      n8nMock as any,
      realtimeMock as any,
    );
  });

  it('ValidationPipe({ whitelist: true }) should preserve all CreateB2bRfqDto and UpdateB2bRfqStatusDto fields', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const rawCreateBody = {
      companyName: 'Sunrise Cafe',
      contactName: 'Trần B',
      email: 'b@sunrise.vn',
      phone: '0909999888',
      businessType: 'CAFE',
      expectedVolume: '300 bánh/ngày',
      productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
      notes: 'Giao lúc 6h',
      unknownInjectedField: 'should-be-stripped',
    };

    const validatedCreate = (await pipe.transform(rawCreateBody, {
      type: 'body',
      metatype: CreateB2bRfqDto,
    })) as Record<string, unknown>;

    expect(validatedCreate.businessType).toBe(BusinessType.CAFE);
    expect(validatedCreate.productInterests).toEqual([
      'Bánh Mì Đông Lạnh B2B',
      'Bánh Mì Que',
    ]);
    expect(validatedCreate.unknownInjectedField).toBeUndefined();

    const validatedUpdate = (await pipe.transform(
      { status: 'QUOTED', adminNote: 'Chiết khấu 15%' },
      { type: 'body', metatype: UpdateB2bRfqStatusDto },
    )) as UpdateB2bRfqStatusDto;

    expect(validatedUpdate.status).toBe(B2bRfqStatus.QUOTED);
    expect(validatedUpdate.adminNote).toBe('Chiết khấu 15%');
  });

  it('create should persist CAFE businessType, string[] productInterests, generated rfqCode, userId, and emit webhook', async () => {
    prismaMock.b2bRfq.create.mockImplementation(async ({ data }) => ({
      ...sampleRfq,
      ...data,
    }));

    const created = await service.create(
      {
        companyName: 'Sunrise Cafe',
        contactName: 'Trần B',
        email: 'b@sunrise.vn',
        phone: '0909999888',
        businessType: BusinessType.CAFE,
        expectedVolume: '300 bánh/ngày',
        productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
        notes: 'Giao lúc 6h',
      },
      'user-b2b-1',
    );

    expect(prismaMock.b2bRfq.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        rfqCode: expect.stringMatching(/^RFQ-\d{8}-\d{4}$/),
        userId: 'user-b2b-1',
        businessType: BusinessType.CAFE,
        productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
      }),
    });
    expect(created.rfqCode).toMatch(/^RFQ-\d{8}-\d{4}$/);
    expect(created.productInterests).toEqual([
      'Bánh Mì Đông Lạnh B2B',
      'Bánh Mì Que',
    ]);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'b2b-rfq',
      expect.objectContaining({
        event: 'b2b-rfq',
        rfqCode: created.rfqCode,
        businessType: BusinessType.CAFE,
        productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
      }),
    );
    expect(realtimeMock.emitB2bCreated).toHaveBeenCalledWith({
      rfqId: created.id,
      rfqCode: created.rfqCode,
      userId: 'user-b2b-1',
    });
  });

  it('create should support Guest submission (userId: null) and default productInterests to []', async () => {
    prismaMock.b2bRfq.create.mockImplementation(async ({ data }) => ({
      ...sampleRfq,
      ...data,
    }));

    const created = await service.create({
      companyName: 'Guest Bakery',
      contactName: 'Lê C',
      email: 'guest@bakery.vn',
      phone: '0901112223',
      businessType: BusinessType.OTHER,
      expectedVolume: '100 bánh/ngày',
    });

    expect(created.userId).toBeNull();
    expect(created.productInterests).toEqual([]);
  });

  it('findMyRfqs should return RFQs matching userId OR case-insensitive email ordered by createdAt desc', async () => {
    prismaMock.b2bRfq.findMany.mockResolvedValue([sampleRfq]);

    const list = await service.findMyRfqs('user-b2b-1', 'B@SUNRISE.VN');

    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { userId: 'user-b2b-1' },
          {
            email: {
              equals: 'B@SUNRISE.VN',
              mode: 'insensitive',
            },
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(list).toEqual([sampleRfq]);
  });

  it('trackRfq should return matching RFQ (including adminNote) and throw 404 when not found', async () => {
    const quotedRfq = {
      ...sampleRfq,
      status: B2bRfqStatus.QUOTED,
      adminNote: 'Đã báo giá chiết khấu 12%',
    };
    prismaMock.b2bRfq.findFirst.mockResolvedValueOnce(quotedRfq);

    const found = await service.trackRfq('rfq-20261130-4521', 'B@SUNRISE.VN');
    expect(found.adminNote).toBe('Đã báo giá chiết khấu 12%');
    expect(prismaMock.b2bRfq.findFirst).toHaveBeenCalledWith({
      where: {
        rfqCode: { equals: 'rfq-20261130-4521', mode: 'insensitive' },
        email: { equals: 'B@SUNRISE.VN', mode: 'insensitive' },
      },
    });

    prismaMock.b2bRfq.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.trackRfq('RFQ-WRONG', 'wrong@email.com'),
    ).rejects.toThrow(NotFoundException);
  });

  it('cancelRfq should allow owner only when status is NEW, forbid non-owner (403), and reject non-NEW (400)', async () => {
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(sampleRfq);
    prismaMock.b2bRfq.update.mockResolvedValueOnce({
      ...sampleRfq,
      status: B2bRfqStatus.CANCELLED,
    });

    const cancelled = await service.cancelRfq(
      'rfq-1',
      'user-b2b-1',
      'b@sunrise.vn',
    );
    expect(cancelled.status).toBe(B2bRfqStatus.CANCELLED);

    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(sampleRfq);
    await expect(
      service.cancelRfq('rfq-1', 'other-user', 'other@domain.vn'),
    ).rejects.toThrow(ForbiddenException);

    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce({
      ...sampleRfq,
      status: B2bRfqStatus.QUOTED,
    });
    await expect(
      service.cancelRfq('rfq-1', 'user-b2b-1', 'b@sunrise.vn'),
    ).rejects.toThrow(BadRequestException);
  });

  it('findAll should filter by status and return paginated data', async () => {
    prismaMock.b2bRfq.findMany.mockResolvedValue([sampleRfq]);
    prismaMock.b2bRfq.count.mockResolvedValue(1);

    const result = await service.findAll({
      status: B2bRfqStatus.NEW,
      page: 1,
      limit: 10,
    });

    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith({
      where: { status: B2bRfqStatus.NEW },
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 10,
    });
    expect(result.meta).toEqual({
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    });
  });

  it('updateStatus should save status + adminNote and throw 404 when missing', async () => {
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.updateStatus('missing-id', { status: B2bRfqStatus.QUOTED }),
    ).rejects.toThrow(NotFoundException);

    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(sampleRfq);
    prismaMock.b2bRfq.update.mockResolvedValueOnce({
      ...sampleRfq,
      status: B2bRfqStatus.QUOTED,
      adminNote: 'Đã gửi bảng giá sỉ Q4',
    });

    const updated = await service.updateStatus('rfq-1', {
      status: B2bRfqStatus.QUOTED,
      adminNote: 'Đã gửi bảng giá sỉ Q4',
    });

    expect(prismaMock.b2bRfq.update).toHaveBeenCalledWith({
      where: { id: 'rfq-1' },
      data: {
        status: B2bRfqStatus.QUOTED,
        adminNote: 'Đã gửi bảng giá sỉ Q4',
      },
    });
    expect(updated.adminNote).toBe('Đã gửi bảng giá sỉ Q4');
  });
});
