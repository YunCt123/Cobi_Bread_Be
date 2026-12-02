import { ConflictException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CategoriesService } from './categories.service.js';

describe('CategoriesService', () => {
  let service: CategoriesService;
  let realtimeMock: { emitCategoryUpdated: ReturnType<typeof vi.fn> };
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
    displayOrder: 1,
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
    realtimeMock = {
      emitCategoryUpdated: vi.fn(),
    };
    service = new CategoriesService(prismaMock as any, realtimeMock as any);
  });

  it('findAll should return flat categories with localized displayName', async () => {
    prismaMock.category.findMany.mockResolvedValue([sampleCategory]);

    const enCats = await service.findAll('en');
    expect(enCats[0].displayName).toBe('Fresh Cream Bread');

    const viCats = await service.findAll('vi');
    expect(viCats[0].displayName).toBe('Bánh Mì Kem Tươi');
  });

  it('findOne should throw NotFoundException when category does not exist', async () => {
    prismaMock.category.findUnique.mockResolvedValue(null);

    await expect(service.findOne('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('create should auto-generate slug and create flat category', async () => {
    prismaMock.category.findUnique.mockResolvedValue(null);
    prismaMock.category.create.mockResolvedValue(sampleCategory);

    const created = await service.create({
      name: 'Bánh Mì Kem Tươi',
      nameEn: 'Fresh Cream Bread',
      displayOrder: 1,
    });

    expect(prismaMock.category.create).toHaveBeenCalledWith({
      data: {
        name: 'Bánh Mì Kem Tươi',
        nameEn: 'Fresh Cream Bread',
        slug: 'banh-mi-kem-tuoi',
        displayOrder: 1,
      },
    });
    expect(created.id).toBe('cat-1');
  });

  it('create should throw ConflictException when slug already exists', async () => {
    prismaMock.category.findUnique.mockResolvedValue(sampleCategory);

    await expect(
      service.create({ name: 'Bánh Mì Kem Tươi' }),
    ).rejects.toThrow(ConflictException);
  });

  it('update should update category fields cleanly', async () => {
    prismaMock.category.findUnique.mockResolvedValue(sampleCategory);
    prismaMock.category.update.mockResolvedValue({
      ...sampleCategory,
      displayOrder: 2,
    });

    const updated = await service.update('cat-1', { displayOrder: 2 });
    expect(updated.displayOrder).toBe(2);
  });

  it('update should throw ConflictException when updating to duplicate slug', async () => {
    prismaMock.category.findUnique
      .mockResolvedValueOnce(sampleCategory)
      .mockResolvedValueOnce({ id: 'cat-2', slug: 'taken-slug' });

    await expect(
      service.update('cat-1', { slug: 'taken-slug' }),
    ).rejects.toThrow(ConflictException);
  });

  it('remove should throw ConflictException if category contains products', async () => {
    prismaMock.category.findUnique.mockResolvedValue({
      ...sampleCategory,
      _count: { products: 3 },
    });

    await expect(service.remove('cat-1')).rejects.toThrow(ConflictException);
    expect(prismaMock.category.delete).not.toHaveBeenCalled();
  });

  it('remove should delete empty category', async () => {
    prismaMock.category.findUnique.mockResolvedValue({
      ...sampleCategory,
      _count: { products: 0 },
    });
    prismaMock.category.delete.mockResolvedValue(sampleCategory);

    const res = await service.remove('cat-1');
    expect(res.id).toBe('cat-1');
  });
});
