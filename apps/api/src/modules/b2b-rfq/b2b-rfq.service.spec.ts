import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { B2bRfqStatus, BusinessType, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { B2bRfqService } from './b2b-rfq.service.js';
import {
  CreateB2bRfqDto,
  QueryB2bRfqDto,
  UpdateB2bRfqStatusDto,
} from './dto/b2b-rfq.dto.js';

describe('B2bRfqService & DTO Contract', () => {
  let service: B2bRfqService;
  let prismaMock: {
    b2bRfq: {
      create: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      groupBy: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    product: {
      findMany: ReturnType<typeof vi.fn>;
    };
    user: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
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
        groupBy: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      product: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      user: {
        findUnique: vi.fn(),
        create: vi.fn(),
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

    expect(prismaMock.b2bRfq.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rfqCode: expect.stringMatching(/^RFQ-\d{8}-\d{4}$/),
          userId: 'user-b2b-1',
          businessType: BusinessType.CAFE,
          productInterests: ['Bánh Mì Đông Lạnh B2B', 'Bánh Mì Que'],
        }),
        include: expect.objectContaining({ items: expect.any(Object) }),
      }),
    );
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

    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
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
        include: expect.objectContaining({ items: expect.any(Object) }),
        orderBy: { createdAt: 'desc' },
      }),
    );
    expect(list).toEqual([sampleRfq]);
  });

  it('trackRfq should return matching RFQ (including adminNote & items) and throw 404 when not found', async () => {
    const quotedRfq = {
      ...sampleRfq,
      status: B2bRfqStatus.QUOTED,
      adminNote: 'Đã báo giá chiết khấu 12%',
    };
    prismaMock.b2bRfq.findFirst.mockResolvedValueOnce(quotedRfq);

    const found = await service.trackRfq('rfq-20261130-4521', 'B@SUNRISE.VN');
    expect(found.adminNote).toBe('Đã báo giá chiết khấu 12%');
    expect(prismaMock.b2bRfq.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          rfqCode: { equals: 'rfq-20261130-4521', mode: 'insensitive' },
          email: { equals: 'B@SUNRISE.VN', mode: 'insensitive' },
        },
        include: expect.objectContaining({ items: expect.any(Object) }),
      }),
    );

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

    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: B2bRfqStatus.NEW },
        include: expect.objectContaining({ items: expect.any(Object) }),
        orderBy: { createdAt: 'desc' },
        skip: 0,
        take: 10,
      }),
    );
    expect(result.meta).toEqual({
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
      statusCounts: {
        ALL: 0,
        NEW: 0,
        CONTACTED: 0,
        QUOTED: 0,
        WON: 0,
        COMPLETED: 0,
        LOST: 0,
        CANCELLED: 0,
      },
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

    expect(prismaMock.b2bRfq.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'rfq-1' },
        data: {
          status: B2bRfqStatus.QUOTED,
          adminNote: 'Đã gửi bảng giá sỉ Q4',
        },
        include: expect.objectContaining({ items: expect.any(Object) }),
      }),
    );
    expect(updated.adminNote).toBe('Đã gửi bảng giá sỉ Q4');
  });

  it('create with items (BE-2) should validate products, persist items, and send productNames to n8n', async () => {
    prismaMock.product.findMany.mockResolvedValueOnce([
      { id: 'prod-1' },
      { id: 'prod-2' },
    ]);
    prismaMock.b2bRfq.create.mockResolvedValueOnce({
      ...sampleRfq,
      items: [
        {
          id: 'item-1',
          rfqId: 'rfq-1',
          productId: 'prod-1',
          quantity: 120,
          product: {
            id: 'prod-1',
            sku: 'CB-B2B-1',
            name: 'Bánh Mì Baguette Đông Lạnh',
            nameEn: 'Frozen Baguette',
          },
        },
        {
          id: 'item-2',
          rfqId: 'rfq-1',
          productId: 'prod-2',
          quantity: null,
          product: {
            id: 'prod-2',
            sku: 'CB-B2B-2',
            name: 'Bánh Mì Que',
            nameEn: 'Breadsticks',
          },
        },
      ],
    });

    const created = await service.create(
      {
        companyName: 'Sunrise Cafe',
        contactName: 'Trần B',
        email: 'b@sunrise.vn',
        phone: '0909999888',
        businessType: BusinessType.CAFE,
        expectedVolume: '300 bánh/ngày',
        items: [
          { productId: 'prod-1', quantity: 100 },
          { productId: 'prod-1', quantity: 20 },
          { productId: 'prod-2' },
        ],
      },
      'user-b2b-1',
    );

    expect(prismaMock.b2bRfq.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          items: {
            create: [
              { productId: 'prod-1', quantity: 120 },
              { productId: 'prod-2', quantity: null },
            ],
          },
        }),
      }),
    );
    expect(created.items).toHaveLength(2);
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'b2b-rfq',
      expect.objectContaining({
        productNames: ['Bánh Mì Baguette Đông Lạnh', 'Bánh Mì Que'],
        items: expect.arrayContaining([
          expect.objectContaining({
            productId: 'prod-1',
            sku: 'CB-B2B-1',
            name: 'Bánh Mì Baguette Đông Lạnh',
            quantity: 120,
          }),
        ]),
      }),
    );
  });

  it('create with non-existent productId in items should throw 400 BadRequestException', async () => {
    prismaMock.product.findMany.mockResolvedValueOnce([{ id: 'prod-1' }]);

    await expect(
      service.create({
        companyName: 'Sunrise Cafe',
        contactName: 'Trần B',
        email: 'b@sunrise.vn',
        phone: '0909999888',
        businessType: BusinessType.CAFE,
        expectedVolume: '100 bánh/ngày',
        items: [{ productId: 'prod-1' }, { productId: 'missing-prod' }],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prismaMock.b2bRfq.create).not.toHaveBeenCalled();
  });

  it('approveRfq (Phase 3) should create exactly 1 B2B account with 7-day temp password, emit webhook, and omit password from response', async () => {
    const guestRfq = {
      ...sampleRfq,
      userId: null,
      email: 'Partner@Sunrise.VN',
      provisionedAt: null,
    };
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(guestRfq);
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.create.mockImplementationOnce(async ({ data }) => ({
      id: 'new-b2b-user-1',
      email: data.email,
      passwordHash: data.passwordHash,
      role: data.role,
      mustChangePassword: data.mustChangePassword,
      tempPasswordExpiresAt: data.tempPasswordExpiresAt,
    }));
    prismaMock.b2bRfq.update
      .mockResolvedValueOnce({ ...guestRfq, userId: 'new-b2b-user-1', provisionedAt: new Date() })
      .mockResolvedValueOnce({
        ...guestRfq,
        userId: 'new-b2b-user-1',
        status: B2bRfqStatus.WON,
        adminNote: 'Đã duyệt đối tác',
        provisionedAt: new Date(),
      });

    const result: any = await service.approveRfq('rfq-1', {
      adminNote: 'Đã duyệt đối tác',
    });

    expect(prismaMock.user.create).toHaveBeenCalledTimes(1);
    const createArgs = prismaMock.user.create.mock.calls[0][0].data;
    expect(createArgs.email).toBe('partner@sunrise.vn');
    expect(createArgs.role).toBe(Role.B2B);
    expect(createArgs.mustChangePassword).toBe(true);
    expect(createArgs.tempPasswordExpiresAt).toBeInstanceOf(Date);
    const diffDays =
      (createArgs.tempPasswordExpiresAt.getTime() - Date.now()) /
      (24 * 60 * 60 * 1000);
    expect(diffDays).toBeGreaterThan(6.9);
    expect(diffDays).toBeLessThanOrEqual(7.1);

    expect(n8nMock.emit).toHaveBeenCalledWith(
      'b2b-account-created',
      expect.objectContaining({
        event: 'b2b-account-created',
        email: 'partner@sunrise.vn',
        companyName: 'Sunrise Cafe',
        contactName: 'Trần B',
        validDays: 7,
        upgradedFromCustomer: false,
      }),
    );
    const emittedTempPassword = n8nMock.emit.mock.calls[0][1].tempPassword;
    expect(typeof emittedTempPassword).toBe('string');
    expect(emittedTempPassword.length).toBeGreaterThanOrEqual(12);
    expect(
      await bcrypt.compare(emittedTempPassword, createArgs.passwordHash),
    ).toBe(true);

    // Response MUST NOT expose tempPassword or passwordHash
    expect(JSON.stringify(result)).not.toContain(emittedTempPassword);
    expect(result.b2bAccountProvisioning).toEqual(
      expect.objectContaining({
        provisioned: true,
        action: 'CREATED',
        userId: 'new-b2b-user-1',
        email: 'partner@sunrise.vn',
      }),
    );
  });

  it('approveRfq should upgrade existing CUSTOMER to B2B without duplicating account', async () => {
    const rfq = { ...sampleRfq, userId: 'cust-99', provisionedAt: null };
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(rfq);
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'cust-99',
      email: 'b@sunrise.vn',
      role: Role.CUSTOMER,
      phone: null,
    });
    prismaMock.user.update.mockResolvedValueOnce({
      id: 'cust-99',
      email: 'b@sunrise.vn',
    });
    prismaMock.b2bRfq.update
      .mockResolvedValueOnce({ ...rfq, provisionedAt: new Date() })
      .mockResolvedValueOnce({ ...rfq, status: B2bRfqStatus.WON });

    const res: any = await service.approveRfq('rfq-1');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cust-99' },
        data: expect.objectContaining({
          role: Role.B2B,
          mustChangePassword: true,
        }),
      }),
    );
    expect(res.b2bAccountProvisioning.action).toBe('UPGRADED_FROM_CUSTOMER');
    expect(n8nMock.emit).toHaveBeenCalledWith(
      'b2b-account-created',
      expect.objectContaining({ upgradedFromCustomer: true }),
    );
  });

  it('re-approving an already provisioned RFQ or existing B2B user should NOT duplicate user or resend email', async () => {
    const alreadyProvisioned = {
      ...sampleRfq,
      status: B2bRfqStatus.WON,
      provisionedAt: new Date('2026-12-16T00:00:00.000Z'),
    };
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce(alreadyProvisioned);
    prismaMock.b2bRfq.update.mockResolvedValueOnce(alreadyProvisioned);

    const res1: any = await service.approveRfq('rfq-1');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(n8nMock.emit).not.toHaveBeenCalled();
    expect(res1.b2bAccountProvisioning.action).toBe('ALREADY_PROVISIONED');

    // Also test internal staff email protection -> 409 Conflict
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce({
      ...sampleRfq,
      provisionedAt: null,
    });
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'staff-1',
      email: 'b@sunrise.vn',
      role: Role.STAFF,
    });
    await expect(service.approveRfq('rfq-1')).rejects.toThrow(ConflictException);
  });

  it('Mục 5: COMPLETED status should pass DTO validation, filter in findAll, appear in statusCounts, and not trigger WON provisioning', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });

    const validatedUpdate = (await pipe.transform(
      { status: 'COMPLETED', adminNote: 'Đã hoàn tất hợp đồng giao hàng' },
      { type: 'body', metatype: UpdateB2bRfqStatusDto },
    )) as UpdateB2bRfqStatusDto;
    expect(validatedUpdate.status).toBe(B2bRfqStatus.COMPLETED);

    const validatedQuery = (await pipe.transform(
      { status: 'COMPLETED', page: 1, limit: 20 },
      { type: 'query', metatype: QueryB2bRfqDto },
    )) as QueryB2bRfqDto;
    expect(validatedQuery.status).toBe(B2bRfqStatus.COMPLETED);

    // Filter & statusCounts in findAll
    prismaMock.b2bRfq.findMany.mockResolvedValueOnce([
      { ...sampleRfq, status: B2bRfqStatus.COMPLETED },
    ]);
    prismaMock.b2bRfq.count.mockResolvedValueOnce(1);
    prismaMock.b2bRfq.groupBy.mockResolvedValueOnce([
      { status: B2bRfqStatus.WON, _count: { _all: 2 } },
      { status: B2bRfqStatus.COMPLETED, _count: { _all: 3 } },
    ]);

    const listRes = await service.findAll({
      status: B2bRfqStatus.COMPLETED,
      page: 1,
      limit: 20,
    });
    expect(prismaMock.b2bRfq.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: B2bRfqStatus.COMPLETED },
      }),
    );
    expect(listRes.meta.statusCounts).toEqual(
      expect.objectContaining({
        ALL: 5,
        WON: 2,
        COMPLETED: 3,
      }),
    );

    // updateStatus -> COMPLETED does NOT alter WON provisioning logic
    prismaMock.b2bRfq.findUnique.mockResolvedValueOnce({
      ...sampleRfq,
      status: B2bRfqStatus.WON,
    });
    prismaMock.b2bRfq.update.mockResolvedValueOnce({
      ...sampleRfq,
      status: B2bRfqStatus.COMPLETED,
      adminNote: 'Hoàn tất',
    });

    const completed = await service.updateStatus('rfq-1', {
      status: B2bRfqStatus.COMPLETED,
      adminNote: 'Hoàn tất',
    });
    expect(completed.status).toBe(B2bRfqStatus.COMPLETED);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(n8nMock.emit).not.toHaveBeenCalled();
  });
});
