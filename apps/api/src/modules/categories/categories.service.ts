import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto.js';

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

function formatCategory(cat: any, lang: string = 'vi') {
  const isEn = lang === 'en';
  return {
    ...cat,
    displayName: isEn && cat.nameEn ? cat.nameEn : cat.name,
    ...(cat.products && {
      products: cat.products.map((p: any) => {
        const { quantity: _quantity, ...productRest } = p;
        return {
          ...productRest,
          displayName: isEn && p.nameEn ? p.nameEn : p.name,
          displayDescription:
            isEn && p.descriptionEn ? p.descriptionEn : (p.description ?? null),
          displayIngredients:
            isEn && p.ingredientsEn ? p.ingredientsEn : p.ingredients,
        };
      }),
    }),
  };
}

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeService: RealtimeService,
  ) {}

  async findAll(
    lang: string = 'vi',
    query?: { page?: number; limit?: number; search?: string },
  ) {
    const search = query?.search?.trim();
    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { nameEn: { contains: search, mode: 'insensitive' as const } },
            { slug: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const isPaginated =
      query?.page !== undefined || query?.limit !== undefined;
    const page = Math.max(1, query?.page ?? 1);
    const limit = Math.min(100, Math.max(1, query?.limit ?? 10));

    const [total, items] = await Promise.all([
      isPaginated
        ? this.prisma.category.count({ where })
        : Promise.resolve(0),
      this.prisma.category.findMany({
        where,
        orderBy: {
          displayOrder: 'asc',
        },
        ...(isPaginated ? { skip: (page - 1) * limit, take: limit } : {}),
        include: {
          _count: {
            select: { products: true },
          },
        },
      }),
    ]);

    const data = items.map((cat) => formatCategory(cat, lang));
    if (!isPaginated) {
      return data;
    }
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

  async findOne(id: string, lang: string = 'vi') {
    const category = await this.prisma.category.findUnique({
      where: { id },
      include: {
        products: {
          where: { isActive: true },
        },
      },
    });

    if (!category) {
      throw new NotFoundException(`Không tìm thấy danh mục với ID: ${id}`);
    }

    return formatCategory(category, lang);
  }

  async create(dto: CreateCategoryDto) {
    const slug = dto.slug?.trim()
      ? dto.slug.trim().toLowerCase()
      : slugify(dto.name);

    const existing = await this.prisma.category.findUnique({
      where: { slug },
    });

    if (existing) {
      throw new ConflictException(`Slug danh mục '${slug}' đã tồn tại`);
    }

    const created = await this.prisma.category.create({
      data: {
        name: dto.name.trim(),
        nameEn: dto.nameEn?.trim() || null,
        slug,
        displayOrder: dto.displayOrder ?? 0,
      },
    });

    this.realtimeService.emitCategoryUpdated({
      categoryId: created.id,
      action: 'created',
    });

    return created;
  }

  async update(id: string, dto: UpdateCategoryDto) {
    const existing = await this.prisma.category.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy danh mục với ID: ${id}`);
    }

    const slug = dto.slug?.trim() ? dto.slug.trim().toLowerCase() : undefined;

    if (slug && slug !== existing.slug) {
      const duplicate = await this.prisma.category.findUnique({
        where: { slug },
      });
      if (duplicate && duplicate.id !== id) {
        throw new ConflictException(`Slug danh mục '${slug}' đã tồn tại`);
      }
    }

    const updated = await this.prisma.category.update({
      where: { id },
      data: {
        ...(dto.name && { name: dto.name.trim() }),
        ...(dto.nameEn !== undefined && { nameEn: dto.nameEn?.trim() || null }),
        ...(slug && { slug }),
        ...(dto.displayOrder !== undefined && {
          displayOrder: dto.displayOrder,
        }),
      },
    });

    this.realtimeService.emitCategoryUpdated({
      categoryId: updated.id,
      action: 'updated',
    });

    return updated;
  }

  async remove(id: string) {
    const existing = await this.prisma.category.findUnique({
      where: { id },
      include: {
        _count: {
          select: { products: true },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy danh mục với ID: ${id}`);
    }

    if (existing._count.products > 0) {
      throw new ConflictException(
        `Không thể xóa danh mục đang chứa ${existing._count.products} sản phẩm`,
      );
    }

    const deleted = await this.prisma.category.delete({
      where: { id },
    });

    this.realtimeService.emitCategoryUpdated({
      categoryId: deleted.id,
      action: 'deleted',
    });

    return deleted;
  }
}
