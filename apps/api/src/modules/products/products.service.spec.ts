import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { BatchStatus, Role, StorageType } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CreateProductDto } from './dto/create-product.dto.js';
import { ProductsService } from './products.service.js';

describe('ProductsService', () => {
  let service: ProductsService;
  let realtimeMock: { emitProductUpdated: ReturnType<typeof vi.fn> };
  let prismaMock: {
    product: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    category: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    branch: {
      findMany: ReturnType<typeof vi.fn>;
    };
    inventoryBatch: {
      findMany: ReturnType<typeof vi.fn>;
    };
  };

  const sampleProduct = {
    id: 'prod-1',
    sku: 'CB-BMKT-PM-75',
    name: 'Bánh Mì Kem Tươi Phô Mai 75g',
    nameEn: 'Fresh Cream Cheese Bread 75g',
    slug: 'banh-mi-kem-tuoi-pho-mai-75g',
    categoryId: 'cat-1',
    price: 29000,
    wholesalePrice: 22000,
    quantity: 45,
    netWeightG: 75,
    storageType: StorageType.FRESH,
    shelfLifeFrozenDays: null,
    shelfLifeChilledDays: 3,
    isB2b: false,
    ingredients: 'Bột mì, sữa tươi',
    ingredientsEn: 'Wheat flour, fresh milk',
    description: 'Mô tả VI',
    descriptionEn: 'English desc',
    images: [],
    isActive: true,
    category: {
      id: 'cat-1',
      name: 'Bánh Mì Kem Tươi',
      nameEn: 'Fresh Cream Bread',
      slug: 'banh-mi-kem-tuoi',
    },
  };

  beforeEach(() => {
    prismaMock = {
      product: {
        count: vi.fn(),
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      category: {
        findUnique: vi.fn(),
      },
      branch: {
        findMany: vi.fn(),
      },
      inventoryBatch: {
        findMany: vi.fn(),
      },
    };
    realtimeMock = {
      emitProductUpdated: vi.fn(),
    };
    service = new ProductsService(prismaMock as any, realtimeMock as any);
  });

  it('findAll (public storefront) should hide quantity completely and format bilingual fields', async () => {
    prismaMock.product.count.mockResolvedValue(1);
    prismaMock.product.findMany.mockResolvedValue([sampleProduct]);

    const res = await service.findAll({
      search: 'Cheese',
      lang: 'en',
      page: 1,
      limit: 10,
    });

    expect(res.data[0].displayName).toBe('Fresh Cream Cheese Bread 75g');
    expect(res.data[0].category.displayName).toBe('Fresh Cream Bread');
    expect(res.data[0]).not.toHaveProperty('quantity');
    expect(res.meta.total).toBe(1);
  });

  it('findAll (admin/manager) should include quantity and allow inactive products', async () => {
    prismaMock.product.count.mockResolvedValue(1);
    prismaMock.product.findMany.mockResolvedValue([
      { ...sampleProduct, isActive: false },
    ]);

    const res = await service.findAll(
      { lang: 'vi', page: 1, limit: 10 },
      { includeQuantity: true, includeInactive: true },
    );

    expect(res.data[0].quantity).toBe(45);
    expect(res.data[0].isActive).toBe(false);
  });

  it('findBySlug should hide quantity for public and show quantity for privileged callers', async () => {
    prismaMock.product.findUnique.mockResolvedValue(sampleProduct);

    const publicProd = await service.findBySlug(
      'banh-mi-kem-tuoi-pho-mai-75g',
      'vi',
      false,
    );
    expect(publicProd).not.toHaveProperty('quantity');

    const adminProd = await service.findBySlug(
      'banh-mi-kem-tuoi-pho-mai-75g',
      'vi',
      true,
    );
    expect(adminProd.quantity).toBe(45);
  });

  it('create should persist quantity and default to 0 when omitted', async () => {
    prismaMock.category.findUnique.mockResolvedValue({ id: 'cat-1' });
    prismaMock.product.findUnique.mockResolvedValue(null);
    prismaMock.product.create.mockResolvedValue({
      ...sampleProduct,
      quantity: 80,
    });

    const created = await service.create({
      sku: 'CB-NEW-1',
      name: 'Bánh Mới',
      categoryId: 'cat-1',
      price: 25000,
      quantity: 80,
      netWeightG: 75,
      storageType: StorageType.FRESH,
      shelfLifeChilledDays: 3,
      ingredients: 'Bột mì',
    });

    expect(prismaMock.product.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ quantity: 80 }),
      }),
    );
    expect(created.quantity).toBe(80);
  });

  it('create should throw NotFoundException if category does not exist', async () => {
    prismaMock.category.findUnique.mockResolvedValue(null);

    await expect(
      service.create({
        sku: 'SKU-1',
        name: 'Test Bread',
        categoryId: 'missing-cat',
        price: 20000,
        netWeightG: 80,
        storageType: StorageType.FRESH,
        shelfLifeChilledDays: 3,
        ingredients: 'Flour',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('create should throw ConflictException if SKU already exists', async () => {
    prismaMock.category.findUnique.mockResolvedValue({ id: 'cat-1' });
    prismaMock.product.findUnique.mockResolvedValueOnce(sampleProduct);

    await expect(
      service.create({
        sku: 'CB-BMKT-PM-75',
        name: 'Another Bread',
        categoryId: 'cat-1',
        price: 20000,
        netWeightG: 80,
        storageType: StorageType.FRESH,
        shelfLifeChilledDays: 3,
        ingredients: 'Flour',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('update should update product price and quantity', async () => {
    prismaMock.product.findUnique.mockResolvedValue(sampleProduct);
    prismaMock.product.update.mockResolvedValue({
      ...sampleProduct,
      price: 35000,
      quantity: 120,
    });

    const updated = await service.update('prod-1', {
      price: 35000,
      quantity: 120,
    });
    expect(updated.price).toBe(35000);
    expect(updated.quantity).toBe(120);
  });

  it('remove should throw ConflictException when product is referenced by batches or orders', async () => {
    prismaMock.product.findUnique.mockResolvedValue({
      ...sampleProduct,
      _count: { inventoryBatches: 1, orderItems: 0 },
    });

    await expect(service.remove('prod-1')).rejects.toThrow(ConflictException);
    expect(prismaMock.product.delete).not.toHaveBeenCalled();
  });

  it('remove should delete unreferenced product', async () => {
    prismaMock.product.findUnique.mockResolvedValue({
      ...sampleProduct,
      _count: { inventoryBatches: 0, orderItems: 0 },
    });
    prismaMock.product.delete.mockResolvedValue(sampleProduct);

    const res = await service.remove('prod-1');
    expect(res.id).toBe('prod-1');
  });

  it('CreateProductDto should preserve null shelfLifeFrozenDays and validate integer quantity', async () => {
    const dto = plainToInstance(CreateProductDto, {
      sku: 'CB-TEST-1',
      name: 'Bánh Test',
      categoryId: 'cat-1',
      price: '30000',
      quantity: '25',
      netWeightG: '90',
      storageType: StorageType.AMBIENT,
      shelfLifeFrozenDays: null,
      shelfLifeChilledDays: '30',
      ingredients: 'Bột mì',
    });

    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
    expect(dto.shelfLifeFrozenDays).toBeNull();
    expect(dto.price).toBe(30000);
    expect(dto.quantity).toBe(25);
  });

  it('getBranchAvailability should query strictly AVAILABLE batches and return isOutOfStock=true when branch has 0 AVAILABLE', async () => {
    prismaMock.product.findUnique.mockResolvedValue(sampleProduct);
    prismaMock.branch.findMany.mockResolvedValue([
      {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        nameEn: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        city: 'TP. Hồ Chí Minh',
        address: '69 Hoàng Văn Thái',
        latitude: 10.7294,
        longitude: 106.7217,
      },
      {
        id: 'branch-hn',
        name: 'Go! Thăng Long',
        nameEn: 'Go! Thang Long',
        region: 'Hà Nội',
        city: 'Hà Nội',
        address: '222 Trần Duy Hưng',
        latitude: 21.0074,
        longitude: 105.7929,
      },
    ]);
    // Chỉ branch-q7 có lô AVAILABLE; branch-hn chỉ có lô IN_TRANSIT nên query AVAILABLE không trả về
    prismaMock.inventoryBatch.findMany.mockResolvedValue([
      { branchId: 'branch-q7', quantity: 12 },
    ]);

    const res = await service.getBranchAvailability('prod-1');

    expect(prismaMock.inventoryBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          productId: 'prod-1',
          status: BatchStatus.AVAILABLE,
        }),
      }),
    );
    expect(res.branches).toEqual([
      expect.objectContaining({
        branchId: 'branch-q7',
        region: 'Hồ Chí Minh',
        availableQty: 12,
        isOutOfStock: false,
      }),
      expect.objectContaining({
        branchId: 'branch-hn',
        region: 'Hà Nội',
        availableQty: 0,
        isOutOfStock: true,
      }),
    ]);
  });

  it('getBatchBranchAvailability should aggregate stock per branch for multiple cart products', async () => {
    prismaMock.branch.findMany.mockResolvedValue([
      {
        id: 'branch-q7',
        name: 'Cobi Bread Tower',
        nameEn: 'Cobi Bread Tower',
        region: 'Hồ Chí Minh',
        city: 'TP. Hồ Chí Minh',
        address: '69 Hoàng Văn Thái',
        latitude: 10.7294,
        longitude: 106.7217,
      },
    ]);
    prismaMock.inventoryBatch.findMany.mockResolvedValue([
      { branchId: 'branch-q7', productId: 'prod-1', quantity: 5 },
      { branchId: 'branch-q7', productId: 'prod-2', quantity: 3 },
    ]);

    const res = await service.getBatchBranchAvailability(['prod-1', 'prod-2']);

    expect(res.branches[0].allInStock).toBe(true);
    expect(res.byProduct['prod-1'][0].availableQty).toBe(5);
    expect(res.byProduct['prod-2'][0].availableQty).toBe(3);
  });

  it('Mục 6: wholesalePrice must NOT leak to public/CUSTOMER/STAFF, must be returned to B2B & ADMIN, and reject wholesalePrice > price', async () => {
    prismaMock.product.count.mockResolvedValue(1);
    prismaMock.product.findMany.mockResolvedValue([sampleProduct]);
    prismaMock.product.findUnique.mockResolvedValue(sampleProduct);

    // 1. Public / CUSTOMER / STAFF -> NO wholesalePrice leakage
    for (const viewerRole of [null, Role.CUSTOMER, Role.STAFF] as const) {
      const list = await service.findAll(
        { lang: 'vi', page: 1, limit: 10 },
        { includeQuantity: false, viewerRole },
      );
      expect(list.data[0]).not.toHaveProperty('wholesalePrice');
      expect(list.data[0]).not.toHaveProperty('effectivePrice');
      expect(list.data[0]).not.toHaveProperty('retailPrice');
      expect(list.data[0]).not.toHaveProperty('isWholesaleApplied');
      expect(list.data[0].price).toBe(29000);

      const detail = await service.findBySlug(
        sampleProduct.slug,
        'vi',
        false,
        viewerRole,
      );
      expect(detail).not.toHaveProperty('wholesalePrice');
      expect(detail).not.toHaveProperty('effectivePrice');
    }

    // 2. B2B viewer -> receives wholesalePrice + retailPrice, still hides internal warehouse quantity
    const b2bList = await service.findAll(
      { lang: 'vi', page: 1, limit: 10 },
      { includeQuantity: false, viewerRole: Role.B2B },
    );
    expect(b2bList.data[0]).not.toHaveProperty('quantity');
    expect(b2bList.data[0].retailPrice).toBe(29000);
    expect(b2bList.data[0].wholesalePrice).toBe(22000);
    expect(b2bList.data[0].effectivePrice).toBe(22000);
    expect(b2bList.data[0].isWholesaleApplied).toBe(true);

    // Fallback 15% discount when product.wholesalePrice is null
    prismaMock.product.findUnique.mockResolvedValueOnce({
      ...sampleProduct,
      price: 20000,
      wholesalePrice: null,
    });
    const b2bFallback = await service.findBySlug(
      sampleProduct.slug,
      'vi',
      false,
      Role.B2B,
    );
    expect(b2bFallback.wholesalePrice).toBe(17000);
    expect(b2bFallback.effectivePrice).toBe(17000);

    // 3. wholesalePrice > price -> 400 BadRequestException
    prismaMock.category.findUnique.mockResolvedValueOnce({ id: 'cat-1' });
    prismaMock.product.findUnique.mockResolvedValue(null);
    await expect(
      service.create({
        sku: 'CB-BAD-WS',
        name: 'Giá sỉ cao hơn giá lẻ',
        categoryId: 'cat-1',
        price: 20000,
        wholesalePrice: 25000,
        netWeightG: 75,
        storageType: StorageType.FRESH,
        shelfLifeChilledDays: 3,
        ingredients: 'Bột mì',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
