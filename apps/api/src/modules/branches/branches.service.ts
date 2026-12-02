import {
  Injectable,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  CreateBranchDto,
  QueryBranchesDto,
  UpdateBranchDto,
} from './dto/branch.dto.js';

function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

function formatBranch(
  branch: any,
  lang: string = 'vi',
  distanceKm?: number | null,
) {
  const isEn = lang === 'en';
  return {
    ...branch,
    displayName: isEn && branch.nameEn ? branch.nameEn : branch.name,
    displayAddress:
      isEn && branch.addressEn ? branch.addressEn : branch.address,
    displayCity: isEn && branch.cityEn ? branch.cityEn : branch.city,
    ...(distanceKm !== undefined && { distanceKm }),
  };
}

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeService: RealtimeService,
  ) {}

  async findAll(langOrQuery: string | QueryBranchesDto = 'vi') {
    const query: QueryBranchesDto =
      typeof langOrQuery === 'string' ? { lang: langOrQuery } : langOrQuery;
    const lang = query.lang ?? 'vi';
    const hasCoords =
      typeof query.lat === 'number' &&
      Number.isFinite(query.lat) &&
      typeof query.lng === 'number' &&
      Number.isFinite(query.lng);

    const where: Prisma.BranchWhereInput = {};
    if (query.region && query.region.trim() !== '') {
      where.region = {
        equals: query.region.trim(),
        mode: 'insensitive',
      };
    }

    const branches = await this.prisma.branch.findMany({
      where,
      orderBy: {
        name: 'asc',
      },
    });

    const formatted = branches.map((b) => {
      if (!hasCoords) {
        return formatBranch(b, lang);
      }
      const distanceKm =
        typeof b.latitude === 'number' && typeof b.longitude === 'number'
          ? calculateDistanceKm(
              query.lat as number,
              query.lng as number,
              b.latitude,
              b.longitude,
            )
          : null;
      return formatBranch(b, lang, distanceKm);
    });

    if (hasCoords) {
      formatted.sort((a, b) => {
        if (a.distanceKm == null && b.distanceKm == null) return 0;
        if (a.distanceKm == null) return 1;
        if (b.distanceKm == null) return -1;
        return a.distanceKm - b.distanceKm;
      });
    }

    return formatted;
  }

  async getRegions(lang: string = 'vi') {
    const branches = await this.prisma.branch.findMany({
      where: { isActive: true },
      orderBy: [{ region: 'asc' }, { name: 'asc' }],
    });

    const regionMap = new Map<string, ReturnType<typeof formatBranch>[]>();
    for (const branch of branches) {
      const regionKey = branch.region || 'Hồ Chí Minh';
      const existingList = regionMap.get(regionKey) ?? [];
      existingList.push(formatBranch(branch, lang));
      regionMap.set(regionKey, existingList);
    }

    return Array.from(regionMap.entries()).map(([region, items]) => ({
      region,
      count: items.length,
      branches: items,
    }));
  }

  async findOne(id: string, lang: string = 'vi') {
    const branch = await this.prisma.branch.findUnique({
      where: { id },
    });
    if (!branch) {
      throw new NotFoundException(`Không tìm thấy chi nhánh với ID: ${id}`);
    }
    return formatBranch(branch, lang);
  }

  async create(dto: CreateBranchDto) {
    const created = await this.prisma.branch.create({
      data: {
        name: dto.name.trim(),
        nameEn: dto.nameEn?.trim() || null,
        address: dto.address.trim(),
        addressEn: dto.addressEn?.trim() || null,
        city: dto.city.trim(),
        cityEn: dto.cityEn?.trim() || null,
        region: dto.region?.trim() || 'Hồ Chí Minh',
        latitude: dto.latitude ?? null,
        longitude: dto.longitude ?? null,
        openHours: dto.openHours.trim(),
        phone: dto.phone.trim(),
        mapEmbedUrl: dto.mapEmbedUrl?.trim() || null,
        isActive: dto.isActive ?? true,
      },
    });
    this.realtimeService.emitBranchUpdated({
      branchId: created.id,
      action: 'created',
    });

    return formatBranch(created);
  }

  async update(id: string, dto: UpdateBranchDto) {
    const existing = await this.prisma.branch.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy chi nhánh với ID: ${id}`);
    }

    const updated = await this.prisma.branch.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.nameEn !== undefined && {
          nameEn: dto.nameEn?.trim() || null,
        }),
        ...(dto.address !== undefined && { address: dto.address.trim() }),
        ...(dto.addressEn !== undefined && {
          addressEn: dto.addressEn?.trim() || null,
        }),
        ...(dto.city !== undefined && { city: dto.city.trim() }),
        ...(dto.cityEn !== undefined && {
          cityEn: dto.cityEn?.trim() || null,
        }),
        ...(dto.region !== undefined && { region: dto.region.trim() }),
        ...(dto.latitude !== undefined && { latitude: dto.latitude }),
        ...(dto.longitude !== undefined && { longitude: dto.longitude }),
        ...(dto.openHours !== undefined && { openHours: dto.openHours.trim() }),
        ...(dto.phone !== undefined && { phone: dto.phone.trim() }),
        ...(dto.mapEmbedUrl !== undefined && {
          mapEmbedUrl: dto.mapEmbedUrl?.trim() || null,
        }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
    this.realtimeService.emitBranchUpdated({
      branchId: updated.id,
      action: 'updated',
    });

    return formatBranch(updated);
  }

  async remove(id: string) {
    const existing = await this.prisma.branch.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            orders: true,
            inventoryBatches: true,
            users: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy chi nhánh với ID: ${id}`);
    }

    if (
      existing._count.orders > 0 ||
      existing._count.inventoryBatches > 0 ||
      existing._count.users > 0
    ) {
      throw new ConflictException(
        `Không thể xóa chi nhánh đang có dữ liệu liên kết (${existing._count.orders} đơn hàng, ${existing._count.inventoryBatches} lô tồn kho, ${existing._count.users} nhân sự). Hãy chuyển trạng thái isActive = false.`,
      );
    }

    const deleted = await this.prisma.branch.delete({
      where: { id },
    });

    this.realtimeService.emitBranchUpdated({
      branchId: deleted.id,
      action: 'deleted',
    });

    return deleted;
  }
}
