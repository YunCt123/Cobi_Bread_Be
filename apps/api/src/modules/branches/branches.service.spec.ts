import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BranchesService } from './branches.service.js';

describe('BranchesService', () => {
  let service: BranchesService;
  let realtimeMock: { emitBranchUpdated: ReturnType<typeof vi.fn> };
  let prismaMock: {
    branch: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
  };

  const sampleBranch = {
    id: 'branch-1',
    name: 'Cobi Bread Tower',
    nameEn: 'Cobi Bread Tower',
    address: '69 Hoàng Văn Thái',
    addressEn: '69 Hoang Van Thai Street',
    city: 'TP. Hồ Chí Minh',
    cityEn: 'Ho Chi Minh City',
    region: 'Hồ Chí Minh',
    latitude: 10.7294,
    longitude: 106.7217,
    openHours: '07:00 - 22:00',
    phone: '028 5411 7799',
    mapEmbedUrl: null,
    isActive: true,
    createdAt: new Date(),
  };

  const hanoiBranch = {
    ...sampleBranch,
    id: 'branch-2',
    name: 'Go! Thăng Long',
    nameEn: 'Go! Thang Long',
    city: 'Hà Nội',
    cityEn: 'Hanoi',
    region: 'Hà Nội',
    latitude: 21.0074,
    longitude: 105.7929,
  };

  beforeEach(() => {
    prismaMock = {
      branch: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
    };
    realtimeMock = {
      emitBranchUpdated: vi.fn(),
    };
    service = new BranchesService(prismaMock as any, realtimeMock as any);
  });

  it('findAll should format bilingual display fields for en and vi', async () => {
    prismaMock.branch.findMany.mockResolvedValue([sampleBranch]);

    const enResult = await service.findAll('en');
    expect(enResult[0].displayAddress).toBe('69 Hoang Van Thai Street');
    expect(enResult[0].displayCity).toBe('Ho Chi Minh City');

    const viResult = await service.findAll('vi');
    expect(viResult[0].displayAddress).toBe('69 Hoàng Văn Thái');
  });

  it('findAll should filter by region and sort nearest branch first when lat/lng provided', async () => {
    prismaMock.branch.findMany.mockResolvedValue([hanoiBranch, sampleBranch]);

    const result = await service.findAll({
      lang: 'vi',
      region: 'Hồ Chí Minh',
      lat: 10.73,
      lng: 106.72,
    });

    expect(prismaMock.branch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          region: { equals: 'Hồ Chí Minh', mode: 'insensitive' },
        },
      }),
    );
    expect(result[0].id).toBe('branch-1');
    expect(typeof result[0].distanceKm).toBe('number');
    expect(result[0].distanceKm).toBeLessThan(result[1].distanceKm);
  });

  it('getRegions should group active branches by region', async () => {
    prismaMock.branch.findMany.mockResolvedValue([hanoiBranch, sampleBranch]);

    const regions = await service.getRegions('vi');

    expect(regions).toHaveLength(2);
    expect(regions[0]).toEqual(
      expect.objectContaining({
        region: 'Hà Nội',
        count: 1,
      }),
    );
    expect(regions[1]).toEqual(
      expect.objectContaining({
        region: 'Hồ Chí Minh',
        count: 1,
      }),
    );
  });

  it('findOne should throw NotFoundException when branch does not exist', async () => {
    prismaMock.branch.findUnique.mockResolvedValue(null);

    await expect(service.findOne('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('create should trim fields and persist new branch', async () => {
    prismaMock.branch.create.mockResolvedValue(sampleBranch);

    const created = await service.create({
      name: '  Cobi Bread Tower ',
      nameEn: ' Cobi Bread Tower ',
      address: ' 69 Hoàng Văn Thái ',
      city: ' TP. Hồ Chí Minh ',
      openHours: '07:00 - 22:00',
      phone: '028 5411 7799',
    });

    expect(prismaMock.branch.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'Cobi Bread Tower',
        address: '69 Hoàng Văn Thái',
        isActive: true,
      }),
    });
    expect(created.id).toBe('branch-1');
  });

  it('update should throw NotFoundException if branch is missing', async () => {
    prismaMock.branch.findUnique.mockResolvedValue(null);

    await expect(
      service.update('missing-id', { name: 'Updated' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('update should update branch fields cleanly', async () => {
    prismaMock.branch.findUnique.mockResolvedValue(sampleBranch);
    prismaMock.branch.update.mockResolvedValue({
      ...sampleBranch,
      isActive: false,
    });

    const updated = await service.update('branch-1', { isActive: false });
    expect(updated.isActive).toBe(false);
  });

  it('remove should throw ConflictException if branch has linked records', async () => {
    prismaMock.branch.findUnique.mockResolvedValue({
      ...sampleBranch,
      _count: { orders: 2, inventoryBatches: 0, users: 1 },
    });

    await expect(service.remove('branch-1')).rejects.toThrow(ConflictException);
    expect(prismaMock.branch.delete).not.toHaveBeenCalled();
  });

  it('remove should delete branch when no linked records exist', async () => {
    prismaMock.branch.findUnique.mockResolvedValue({
      ...sampleBranch,
      _count: { orders: 0, inventoryBatches: 0, users: 0 },
    });
    prismaMock.branch.delete.mockResolvedValue(sampleBranch);

    const result = await service.remove('branch-1');
    expect(result.id).toBe('branch-1');
    expect(prismaMock.branch.delete).toHaveBeenCalledWith({
      where: { id: 'branch-1' },
    });
  });
});
