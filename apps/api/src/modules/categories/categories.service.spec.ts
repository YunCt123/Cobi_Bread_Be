import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CategoriesService } from './categories.service.js';

describe('CategoriesService', () => {
  let service: CategoriesService;
  let prismaMock: {
    category: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
  };

  const sampleCategory = {
    id: 'cat-1',
    name: 'Bánh Mì Kem Tươi',
    nameEn: 'Fresh Cream Bread',
    slug: 'banh-mi-kem-tuoi',
    parentId: null,
    displayOrder: 1,
    children: [],
  };

  beforeEach(() => {
    prismaMock = {
      category: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
    };
    service = new CategoriesService(prismaMock as any);
  });

  it('findAll should return localized displayName', async () => {
    prismaMock.category.findMany.mockResolvedValue([sampleCategory]);

    const enCats = await service.findAll('en');
    expect(enCats[0].displayName).toBe('Fresh Cream Bread');

    const viCats = await service.findAll('vi');
    expect(viCats[0].displayName).toBe('Bánh Mì Kem Tươi');
  });

  it('create should auto-generate slug and create category', async () => {
    prismaMock.category.findUnique.mockResolvedValue(null);
    prismaMock.category.create.mockResolvedValue(sampleCategory);

    const created = await service.create({
      name: 'Bánh Mì Kem Tươi',
      nameEn: 'Fresh Cream Bread',
      displayOrder: 1,
    });

    expect(prismaMock.category.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        slug: 'banh-mi-kem-tuoi',
        parentId: null,
      }),
    });
    expect(created.id).toBe('cat-1');
  });

  it('create should throw ConflictException when slug already exists', async () => {
    prismaMock.category.findUnique.mockResolvedValue(sampleCategory);

    await expect(
      service.create({ name: 'Bánh Mì Kem Tươi' }),
    ).rejects.toThrow(ConflictException);
  });

  it('update should throw BadRequestException if category sets itself as parent', async () => {
    prismaMock.category.findUnique.mockResolvedValue(sampleCategory);

    await expect(
      service.update('cat-1', { parentId: 'cat-1' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('update should throw NotFoundException if parentId does not exist', async () => {
    prismaMock.category.findUnique
      .mockResolvedValueOnce(sampleCategory)
      .mockResolvedValueOnce(null);

    await expect(
      service.update('cat-1', { parentId: 'missing-parent' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('remove should throw ConflictException if category contains products', async () => {
    prismaMock.category.findUnique.mockResolvedValue({
      ...sampleCategory,
      _count: { products: 3, children: 0 },
    });

    await expect(service.remove('cat-1')).rejects.toThrow(ConflictException);
    expect(prismaMock.category.delete).not.toHaveBeenCalled();
  });

  it('remove should delete empty category', async () => {
    prismaMock.category.findUnique.mockResolvedValue({
      ...sampleCategory,
      _count: { products: 0, children: 0 },
    });
    prismaMock.category.delete.mockResolvedValue(sampleCategory);

    const res = await service.remove('cat-1');
    expect(res.id).toBe('cat-1');
  });
});
