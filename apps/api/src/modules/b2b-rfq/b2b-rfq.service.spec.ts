import { NotFoundException } from '@nestjs/common';
import { BusinessType, RfqStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { B2bRfqService } from './b2b-rfq.service.js';

describe('B2bRfqService', () => {
  let service: B2bRfqService;
  let prismaMock: {
    b2bRfq: {
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let n8nMock: { emit: ReturnType<typeof vi.fn> };

  const sampleRfq = {
    id: 'rfq-1',
    companyName: 'Sunrise Cafe',
    contactName: 'Trần B',
    email: 'b@sunrise.vn',
    phone: '0909999888',
    businessType: BusinessType.CAFE,
    expectedVolume: '300 bánh/ngày',
    productInterests: ['Bánh Mì Kem Tươi'],
    notes: 'Giao lúc 6h',
    status: RfqStatus.NEW,
    createdAt: new Date('2026-11-30T08:00:00.000Z'),
    updatedAt: new Date('2026-11-30T08:00:00.000Z'),
  };

  beforeEach(() => {
    prismaMock = {
      b2bRfq: {
        create: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
    };
    n8nMock = {
      emit: vi.fn().mockResolvedValue(undefined),
    };
    service = new B2bRfqService(prismaMock as any, n8nMock as any);
  });

  it('create should persist RFQ and emit b2b-rfq webhook', async () => {
    prismaMock.b2bRfq.create.mockResolvedValue(sampleRfq);

    const created = await service.create({
      companyName: sampleRfq.companyName,
      contactName: sampleRfq.contactName,
      email: sampleRfq.email,
      phone: sampleRfq.phone,
      businessType: sampleRfq.businessType,
      expectedVolume: sampleRfq.expectedVolume,
      productInterests: sampleRfq.productInterests,
      notes: sampleRfq.notes,
    });

    expect(created.id).toBe('rfq-1');
    expect(prismaMock.b2bRfq.create).toHaveBeenCalledTimes(1);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'b2b-rfq',
      expect.objectContaining({
        event: 'b2b-rfq',
        rfqId: 'rfq-1',
        companyName: 'Sunrise Cafe',
        businessType: BusinessType.CAFE,
      }),
    );
  });

  it('findAll should filter by status and paginate results', async () => {
    prismaMock.b2bRfq.findMany.mockResolvedValue([sampleRfq]);
    prismaMock.b2bRfq.count.mockResolvedValue(1);

    const result = await service.findAll({
      status: RfqStatus.NEW,
      page: 1,
      limit: 10,
    });

    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith({
      where: { status: RfqStatus.NEW },
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 10,
    });
    expect(result.data).toHaveLength(1);
    expect(result.meta).toEqual({
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    });
  });

  it('updateStatus should throw NotFoundException if RFQ does not exist', async () => {
    prismaMock.b2bRfq.findUnique.mockResolvedValue(null);

    await expect(
      service.updateStatus('missing-id', { status: RfqStatus.QUOTED }),
    ).rejects.toThrow(NotFoundException);
  });

  it('updateStatus should update RFQ status when found', async () => {
    prismaMock.b2bRfq.findUnique.mockResolvedValue(sampleRfq);
    prismaMock.b2bRfq.update.mockResolvedValue({
      ...sampleRfq,
      status: RfqStatus.QUOTED,
    });

    const updated = await service.updateStatus('rfq-1', {
      status: RfqStatus.QUOTED,
    });

    expect(updated.status).toBe(RfqStatus.QUOTED);
  });
});
