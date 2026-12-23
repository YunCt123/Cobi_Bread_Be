import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { BatchStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { NearExpiryDiscountService } from '../near-expiry-discount/near-expiry-discount.service.js';
import {
  BranchNearExpiryConfigLike,
  resolveNearExpiryBatchPricing,
} from '../near-expiry-discount/near-expiry-pricing.helper.js';
import { QueryProductDto } from './dto/query-product.dto.js';
import { CreateProductDto } from './dto/create-product.dto.js';
import { UpdateProductDto } from './dto/update-product.dto.js';
import { resolveWholesaleUnitPrice } from './product-pricing.helper.js';

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function formatProduct(
  product: any,
  lang: string = 'vi',
  includeQuantity: boolean = false,
  viewerRole?: Role | null,
) {
  const isEn = lang === 'en';
  const { quantity, wholesalePrice, ...rest } = product;
  const isAdminOrManager =
    viewerRole === Role.ADMIN ||
    viewerRole === Role.BRANCH_MANAGER ||
    includeQuantity;
  const isB2bViewer = viewerRole === Role.B2B;
  const computedWholesale = resolveWholesaleUnitPrice({
    price: product.price,
    wholesalePrice,
  });

  return {
    ...rest,
    ...(includeQuantity && { quantity }),
    ...(isAdminOrManager && {
      wholesalePrice: wholesalePrice ?? null,
      effectiveWholesalePrice: computedWholesale,
    }),
    ...(isB2bViewer && {
      retailPrice: product.price,
      wholesalePrice: computedWholesale,
      effectivePrice: computedWholesale,
      isWholesaleApplied: true,
    }),
    displayName: isEn && product.nameEn ? product.nameEn : product.name,
    displayDescription:
      isEn && product.descriptionEn
        ? product.descriptionEn
        : (product.description ?? null),
    displayIngredients:
      isEn && product.ingredientsEn
        ? product.ingredientsEn
        : product.ingredients,
    ...(product.category && {
      category: {
        ...product.category,
        displayName:
          isEn && product.category.nameEn
            ? product.category.nameEn
            : product.category.name,
      },
    }),
  };
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeService: RealtimeService,
    @Optional()
    private readonly nearExpiryDiscountService?: NearExpiryDiscountService,
  ) {}

  private async resolveBranchPricingForProducts(
    branchId: string,
    products: Array<{ id: string; price: number; wholesalePrice?: number | null }>,
    viewerRole?: Role | null,
  ) {
    const normalizedBranchId = branchId.trim();
    if (!normalizedBranchId || products.length === 0) {
      return new Map<string, Record<string, unknown>>();
    }

    const now = new Date();
    const productIds = products.map((p) => p.id);

    const branchConfig: BranchNearExpiryConfigLike =
      this.nearExpiryDiscountService
        ? await this.nearExpiryDiscountService.loadBranchPricingConfig(
            normalizedBranchId,
          )
        : { programEnabled: false, applyToB2b: false, rules: [] };

    const batches = await this.prisma.inventoryBatch.findMany({
      where: {
        branchId: normalizedBranchId,
        productId: { in: productIds },
        status: BatchStatus.AVAILABLE,
        quantity: { gt: 0 },
        expiresAt: { gt: now },
      },
      orderBy: { expiresAt: 'asc' },
      select: {
        id: true,
        productId: true,
        batchCode: true,
        quantity: true,
        expiresAt: true,
      },
    });

    const earliestByProduct = new Map<
      string,
      {
        id: string;
        batchCode: string;
        quantity: number;
        expiresAt: Date;
        totalAvailableQty: number;
      }
    >();

    for (const batch of batches) {
      const existing = earliestByProduct.get(batch.productId);
      if (!existing) {
        earliestByProduct.set(batch.productId, {
          id: batch.id,
          batchCode: batch.batchCode,
          quantity: batch.quantity,
          expiresAt: batch.expiresAt,
          totalAvailableQty: batch.quantity,
        });
      } else {
        existing.totalAvailableQty += batch.quantity;
      }
    }

    const result = new Map<string, Record<string, unknown>>();
    for (const product of products) {
      const fefo = earliestByProduct.get(product.id);
      const pricing = resolveNearExpiryBatchPricing({
        retailPrice: product.price,
        wholesalePrice: product.wholesalePrice,
        buyerRole: viewerRole,
        branchConfig,
        batchExpiresAt: fefo?.expiresAt ?? null,
        now,
      });

      result.set(product.id, {
        branchId: normalizedBranchId,
        originalPrice: pricing.originalUnitPrice,
        effectivePrice: pricing.unitPrice,
        discountPercent: pricing.discountPercent,
        nearExpiryDiscountAmount: pricing.nearExpiryUnitDiscount,
        isNearExpiryApplied: pricing.isNearExpiryApplied,
        discountReason: pricing.discountReason,
        availableQty: fefo?.totalAvailableQty ?? 0,
        isOutOfStock: !fefo || fefo.totalAvailableQty <= 0,
        fefoBatchId: fefo?.id ?? null,
        fefoBatchCode: fefo?.batchCode ?? null,
        fefoBatchQuantity: fefo?.quantity ?? 0,
        fefoExpiresAt: fefo?.expiresAt ?? null,
        hoursRemaining:
          pricing.hoursRemaining !== null
            ? Math.round(pricing.hoursRemaining * 100) / 100
            : null,
      });
    }

    return result;
  }

  async findAll(
    query: QueryProductDto,
    options?: {
      includeQuantity?: boolean;
      includeInactive?: boolean;
      viewerRole?: Role | null;
    },
  ) {
    const {
      categorySlug,
      storageType,
      isB2b,
      search,
      page = 1,
      limit = 20,
      lang = 'vi',
      includeInactive,
    } = query;

    const includeQuantity = options?.includeQuantity ?? false;
    const allowInactive =
      includeQuantity && (options?.includeInactive || includeInactive);

    const where: Prisma.ProductWhereInput = {
      ...(!allowInactive && { isActive: true }),
    };

    if (categorySlug) {
      where.category = {
        slug: categorySlug.trim().toLowerCase(),
      };
    }

    if (storageType) {
      where.storageType = storageType;
    }

    if (isB2b !== undefined) {
      where.isB2b = isB2b;
    }

    if (search && search.trim() !== '') {
      const searchTerm = search.trim();
      where.OR = [
        { name: { contains: searchTerm, mode: 'insensitive' } },
        { nameEn: { contains: searchTerm, mode: 'insensitive' } },
        { sku: { contains: searchTerm, mode: 'insensitive' } },
        { description: { contains: searchTerm, mode: 'insensitive' } },
        { descriptionEn: { contains: searchTerm, mode: 'insensitive' } },
      ];
    }

    const skip = (page - 1) * limit;

    const [total, items] = await Promise.all([
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              nameEn: true,
              slug: true,
            },
          },
        },
      }),
    ]);

    const branchPricingMap = query.branchId?.trim()
      ? await this.resolveBranchPricingForProducts(
          query.branchId,
          items,
          options?.viewerRole,
        )
      : null;

    return {
      data: items.map((item) => {
        const formatted = formatProduct(
          item,
          lang,
          includeQuantity,
          options?.viewerRole,
        );
        const branchPricing = branchPricingMap?.get(item.id);
        if (!branchPricing) {
          return formatted;
        }
        return {
          ...formatted,
          effectivePrice: branchPricing.effectivePrice,
          branchPricing,
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findBySlug(
    slug: string,
    lang: string = 'vi',
    includeQuantity: boolean = false,
    viewerRole?: Role | null,
    branchId?: string,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { slug: slug.trim().toLowerCase() },
      include: {
        category: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            slug: true,
            displayOrder: true,
          },
        },
      },
    });

    if (!product) {
      throw new NotFoundException(`Không tìm thấy sản phẩm với slug: ${slug}`);
    }

    const formatted = formatProduct(product, lang, includeQuantity, viewerRole);
    if (!branchId?.trim()) {
      return formatted;
    }

    const branchPricingMap = await this.resolveBranchPricingForProducts(
      branchId,
      [product],
      viewerRole,
    );
    const branchPricing = branchPricingMap.get(product.id);
    return {
      ...formatted,
      ...(branchPricing && {
        effectivePrice: branchPricing.effectivePrice,
        branchPricing,
      }),
    };
  }

  async create(dto: CreateProductDto) {
    // 1. Kiểm tra Category
    const category = await this.prisma.category.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category) {
      throw new NotFoundException(
        `Không tìm thấy danh mục với ID: ${dto.categoryId}`,
      );
    }

    // 2. Kiểm tra SKU
    const sku = dto.sku.trim();
    const existingSku = await this.prisma.product.findUnique({
      where: { sku },
    });
    if (existingSku) {
      throw new ConflictException(`SKU '${sku}' đã tồn tại trong hệ thống`);
    }

    // 3. Chuẩn hóa & kiểm tra Slug
    const slug = dto.slug?.trim()
      ? dto.slug.trim().toLowerCase()
      : slugify(dto.name);
    const existingSlug = await this.prisma.product.findUnique({
      where: { slug },
    });
    if (existingSlug) {
      throw new ConflictException(`Slug '${slug}' đã tồn tại trong hệ thống`);
    }

    if (
      dto.wholesalePrice !== undefined &&
      dto.wholesalePrice !== null &&
      dto.wholesalePrice > dto.price
    ) {
      throw new BadRequestException(
        'Giá sỉ (wholesalePrice) không được lớn hơn giá bán lẻ (price)',
      );
    }

    const created = await this.prisma.product.create({
      data: {
        sku,
        name: dto.name.trim(),
        nameEn: dto.nameEn?.trim() || null,
        slug,
        categoryId: dto.categoryId,
        price: dto.price,
        wholesalePrice: dto.wholesalePrice ?? null,
        quantity: dto.quantity ?? 0,
        netWeightG: dto.netWeightG,
        storageType: dto.storageType,
        shelfLifeFrozenDays: dto.shelfLifeFrozenDays ?? null,
        shelfLifeChilledDays: dto.shelfLifeChilledDays,
        isB2b: dto.isB2b ?? false,
        ingredients: dto.ingredients.trim(),
        ingredientsEn: dto.ingredientsEn?.trim() || null,
        nutritionJson: dto.nutritionJson ?? Prisma.JsonNull,
        images: dto.images ?? [],
        description: dto.description?.trim() || null,
        descriptionEn: dto.descriptionEn?.trim() || null,
        isActive: dto.isActive ?? true,
      },
      include: {
        category: true,
      },
    });

    this.realtimeService.emitProductUpdated({
      productId: created.id,
      action: 'created',
    });

    return created;
  }

  async update(id: string, dto: UpdateProductDto) {
    const existing = await this.prisma.product.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy sản phẩm với ID: ${id}`);
    }

    if (dto.categoryId) {
      const category = await this.prisma.category.findUnique({
        where: { id: dto.categoryId },
      });
      if (!category) {
        throw new NotFoundException(
          `Không tìm thấy danh mục với ID: ${dto.categoryId}`,
        );
      }
    }

    if (dto.sku && dto.sku.trim() !== existing.sku) {
      const duplicateSku = await this.prisma.product.findUnique({
        where: { sku: dto.sku.trim() },
      });
      if (duplicateSku && duplicateSku.id !== id) {
        throw new ConflictException(
          `SKU '${dto.sku}' đã tồn tại trong hệ thống`,
        );
      }
    }

    const slug = dto.slug?.trim() ? dto.slug.trim().toLowerCase() : undefined;
    if (slug && slug !== existing.slug) {
      const duplicateSlug = await this.prisma.product.findUnique({
        where: { slug },
      });
      if (duplicateSlug && duplicateSlug.id !== id) {
        throw new ConflictException(
          `Slug '${slug}' đã tồn tại trong hệ thống`,
        );
      }
    }

    const nextRetailPrice = dto.price ?? existing.price;
    const nextWholesalePrice =
      dto.wholesalePrice !== undefined
        ? dto.wholesalePrice
        : existing.wholesalePrice;
    if (
      nextWholesalePrice !== null &&
      nextWholesalePrice !== undefined &&
      nextWholesalePrice > nextRetailPrice
    ) {
      throw new BadRequestException(
        'Giá sỉ (wholesalePrice) không được lớn hơn giá bán lẻ (price)',
      );
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.sku && { sku: dto.sku.trim() }),
        ...(dto.name && { name: dto.name.trim() }),
        ...(dto.nameEn !== undefined && {
          nameEn: dto.nameEn?.trim() || null,
        }),
        ...(slug && { slug }),
        ...(dto.categoryId && { categoryId: dto.categoryId }),
        ...(dto.price !== undefined && { price: dto.price }),
        ...(dto.wholesalePrice !== undefined && {
          wholesalePrice: dto.wholesalePrice,
        }),
        ...(dto.quantity !== undefined && { quantity: dto.quantity }),
        ...(dto.netWeightG !== undefined && { netWeightG: dto.netWeightG }),
        ...(dto.storageType && { storageType: dto.storageType }),
        ...(dto.shelfLifeFrozenDays !== undefined && {
          shelfLifeFrozenDays: dto.shelfLifeFrozenDays,
        }),
        ...(dto.shelfLifeChilledDays !== undefined && {
          shelfLifeChilledDays: dto.shelfLifeChilledDays,
        }),
        ...(dto.isB2b !== undefined && { isB2b: dto.isB2b }),
        ...(dto.ingredients && { ingredients: dto.ingredients.trim() }),
        ...(dto.ingredientsEn !== undefined && {
          ingredientsEn: dto.ingredientsEn?.trim() || null,
        }),
        ...(dto.nutritionJson !== undefined && {
          nutritionJson: dto.nutritionJson ?? Prisma.JsonNull,
        }),
        ...(dto.images !== undefined && { images: dto.images }),
        ...(dto.description !== undefined && {
          description: dto.description?.trim() || null,
        }),
        ...(dto.descriptionEn !== undefined && {
          descriptionEn: dto.descriptionEn?.trim() || null,
        }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
      include: {
        category: true,
      },
    });

    this.realtimeService.emitProductUpdated({
      productId: updated.id,
      action: 'updated',
    });

    return updated;
  }

  async remove(id: string) {
    const existing = await this.prisma.product.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            inventoryBatches: true,
            orderItems: true,
          },
        },
      },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy sản phẩm với ID: ${id}`);
    }

    if (
      existing._count.inventoryBatches > 0 ||
      existing._count.orderItems > 0
    ) {
      throw new ConflictException(
        `Không thể xóa sản phẩm đang có dữ liệu liên kết (${existing._count.inventoryBatches} lô tồn kho, ${existing._count.orderItems} dòng đơn hàng). Hãy chuyển isActive = false.`,
      );
    }

    const deleted = await this.prisma.product.delete({
      where: { id },
    });

    this.realtimeService.emitProductUpdated({
      productId: deleted.id,
      action: 'deleted',
    });

    return deleted;
  }

  async getBranchAvailability(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        name: true,
        nameEn: true,
        sku: true,
      },
    });
    if (!product) {
      throw new NotFoundException(`Không tìm thấy sản phẩm với ID: ${productId}`);
    }

    const now = new Date();
    const [branches, batches] = await Promise.all([
      this.prisma.branch.findMany({
        where: { isActive: true },
        orderBy: [{ region: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.inventoryBatch.findMany({
        where: {
          productId,
          status: BatchStatus.AVAILABLE,
          quantity: { gt: 0 },
          expiresAt: { gt: now },
        },
        select: {
          branchId: true,
          quantity: true,
        },
      }),
    ]);

    const stockByBranch = new Map<string, number>();
    for (const batch of batches) {
      stockByBranch.set(
        batch.branchId,
        (stockByBranch.get(batch.branchId) ?? 0) + batch.quantity,
      );
    }

    return {
      productId: product.id,
      productName: product.name,
      productNameEn: product.nameEn,
      sku: product.sku,
      branches: branches.map((b) => {
        const availableQty = stockByBranch.get(b.id) ?? 0;
        return {
          branchId: b.id,
          branchName: b.name,
          branchNameEn: b.nameEn,
          region: b.region,
          city: b.city,
          address: b.address,
          latitude: b.latitude,
          longitude: b.longitude,
          availableQty,
          isOutOfStock: availableQty <= 0,
        };
      }),
    };
  }

  async getBatchBranchAvailability(productIds: string[]) {
    const uniqueIds = Array.from(
      new Set(productIds.map((id) => id.trim()).filter(Boolean)),
    );
    const now = new Date();

    const [branches, batches] = await Promise.all([
      this.prisma.branch.findMany({
        where: { isActive: true },
        orderBy: [{ region: 'asc' }, { name: 'asc' }],
      }),
      uniqueIds.length > 0
        ? this.prisma.inventoryBatch.findMany({
            where: {
              productId: { in: uniqueIds },
              status: BatchStatus.AVAILABLE,
              quantity: { gt: 0 },
              expiresAt: { gt: now },
            },
            select: {
              branchId: true,
              productId: true,
              quantity: true,
            },
          })
        : Promise.resolve([]),
    ]);

    const stockMap = new Map<string, number>();
    for (const batch of batches) {
      const key = `${batch.branchId}:${batch.productId}`;
      stockMap.set(key, (stockMap.get(key) ?? 0) + batch.quantity);
    }

    return {
      productIds: uniqueIds,
      branches: branches.map((b) => {
        const products = uniqueIds.map((pid) => {
          const availableQty = stockMap.get(`${b.id}:${pid}`) ?? 0;
          return {
            productId: pid,
            availableQty,
            isOutOfStock: availableQty <= 0,
          };
        });
        return {
          branchId: b.id,
          branchName: b.name,
          branchNameEn: b.nameEn,
          region: b.region,
          city: b.city,
          address: b.address,
          latitude: b.latitude,
          longitude: b.longitude,
          allInStock: products.every((p) => !p.isOutOfStock),
          products,
        };
      }),
      byProduct: Object.fromEntries(
        uniqueIds.map((pid) => [
          pid,
          branches.map((b) => {
            const availableQty = stockMap.get(`${b.id}:${pid}`) ?? 0;
            return {
              branchId: b.id,
              branchName: b.name,
              region: b.region,
              address: b.address,
              latitude: b.latitude,
              longitude: b.longitude,
              availableQty,
              isOutOfStock: availableQty <= 0,
            };
          }),
        ]),
      ),
    };
  }
}
