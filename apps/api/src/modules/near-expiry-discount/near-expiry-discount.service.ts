import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  BranchNearExpiryConfigLike,
  MAX_DISCOUNT_PERCENT,
  MAX_HOURS_BEFORE_EXPIRY,
  MIN_DISCOUNT_PERCENT,
  MIN_HOURS_BEFORE_EXPIRY,
} from './near-expiry-pricing.helper.js';
import {
  NearExpiryDiscountRuleInputDto,
  PutNearExpiryDiscountConfigDto,
} from './dto/near-expiry-discount.dto.js';

const BRANCH_NOT_FOUND_MESSAGE = 'Không tìm thấy chi nhánh';

@Injectable()
export class NearExpiryDiscountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtimeService: RealtimeService,
  ) {}

  private async assertBranchAccess(
    branchId: string,
    callerRole: Role,
    callerBranchId?: string | null,
  ) {
    const normalizedBranchId = branchId.trim();

    if (callerRole === Role.BRANCH_MANAGER) {
      if (!callerBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chưa được gán vào chi nhánh nào',
        );
      }
      if (normalizedBranchId !== callerBranchId) {
        // Thống nhất 404 như Mục A để không lộ chi nhánh khác
        throw new NotFoundException(BRANCH_NOT_FOUND_MESSAGE);
      }
    } else if (callerRole !== Role.ADMIN) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập cấu hình giảm giá cận date',
      );
    }

    const branch = await this.prisma.branch.findUnique({
      where: { id: normalizedBranchId },
      select: {
        id: true,
        nearExpiryDiscountEnabled: true,
        nearExpiryApplyB2b: true,
      },
    });

    if (!branch) {
      throw new NotFoundException(BRANCH_NOT_FOUND_MESSAGE);
    }

    return branch;
  }

  /**
   * Validate toàn bộ danh sách mốc giảm trước khi ghi vào DB (all-or-nothing).
   */
  validateRules(rules: NearExpiryDiscountRuleInputDto[]): Array<{
    hoursBeforeExpiry: number;
    discountPercent: number;
    isActive: boolean;
  }> {
    const seenHours = new Set<number>();
    const normalized: Array<{
      hoursBeforeExpiry: number;
      discountPercent: number;
      isActive: boolean;
    }> = [];

    for (const rule of rules) {
      const hours = rule.hoursBeforeExpiry;
      const percent = rule.discountPercent;
      const isActive = rule.isActive ?? true;

      if (
        !Number.isInteger(hours) ||
        hours < MIN_HOURS_BEFORE_EXPIRY ||
        hours > MAX_HOURS_BEFORE_EXPIRY
      ) {
        throw new BadRequestException(
          `Mốc giờ (${hours}) phải là số nguyên từ ${MIN_HOURS_BEFORE_EXPIRY} đến ${MAX_HOURS_BEFORE_EXPIRY}`,
        );
      }

      if (
        !Number.isInteger(percent) ||
        percent < MIN_DISCOUNT_PERCENT ||
        percent > MAX_DISCOUNT_PERCENT
      ) {
        throw new BadRequestException(
          `Phần trăm giảm (${percent}%) phải là số nguyên từ ${MIN_DISCOUNT_PERCENT} đến ${MAX_DISCOUNT_PERCENT}`,
        );
      }

      if (seenHours.has(hours)) {
        throw new ConflictException(
          `Mốc ${hours} giờ bị trùng lặp trong cấu hình chi nhánh`,
        );
      }
      seenHours.add(hours);

      normalized.push({
        hoursBeforeExpiry: hours,
        discountPercent: percent,
        isActive,
      });
    }

    // Kiểm tra đơn điệu trên các mốc đang active: mốc gần hạn (giờ nhỏ hơn) không được giảm ít hơn mốc xa hạn
    const activeSortedAsc = normalized
      .filter((r) => r.isActive)
      .sort((a, b) => a.hoursBeforeExpiry - b.hoursBeforeExpiry);

    for (let i = 0; i < activeSortedAsc.length - 1; i++) {
      const nearer = activeSortedAsc[i];
      const farther = activeSortedAsc[i + 1];
      if (nearer.discountPercent < farther.discountPercent) {
        throw new BadRequestException(
          `Mốc gần hạn hơn (${nearer.hoursBeforeExpiry} giờ: ${nearer.discountPercent}%) không được có phần trăm giảm thấp hơn mốc xa hạn hơn (${farther.hoursBeforeExpiry} giờ: ${farther.discountPercent}%)`,
        );
      }
    }

    return normalized;
  }

  async getBranchConfig(
    branchId: string,
    callerRole: Role,
    callerBranchId?: string | null,
  ) {
    const branch = await this.assertBranchAccess(
      branchId,
      callerRole,
      callerBranchId,
    );

    const rules = await this.prisma.nearExpiryDiscountRule.findMany({
      where: { branchId: branch.id },
      orderBy: { hoursBeforeExpiry: 'desc' },
      select: {
        id: true,
        branchId: true,
        hoursBeforeExpiry: true,
        discountPercent: true,
        isActive: true,
        updatedById: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return {
      branchId: branch.id,
      programEnabled: Boolean(branch.nearExpiryDiscountEnabled),
      applyToB2b: Boolean(branch.nearExpiryApplyB2b),
      rules,
    };
  }

  async replaceBranchConfig(
    branchId: string,
    dto: PutNearExpiryDiscountConfigDto,
    callerRole: Role,
    callerUserId: string,
    callerBranchId?: string | null,
  ) {
    const branch = await this.assertBranchAccess(
      branchId,
      callerRole,
      callerBranchId,
    );

    // Validate toàn bộ trước khi mở transaction — lỗi một mốc là không ghi gì cả
    const validatedRules = this.validateRules(dto.rules ?? []);
    const nextApplyToB2b =
      dto.applyToB2b !== undefined
        ? dto.applyToB2b
        : Boolean(branch.nearExpiryApplyB2b);

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.branch.update({
        where: { id: branch.id },
        data: {
          nearExpiryDiscountEnabled: dto.programEnabled,
          nearExpiryApplyB2b: nextApplyToB2b,
        },
      });

      await tx.nearExpiryDiscountRule.deleteMany({
        where: { branchId: branch.id },
      });

      if (validatedRules.length > 0) {
        await tx.nearExpiryDiscountRule.createMany({
          data: validatedRules.map((r) => ({
            branchId: branch.id,
            hoursBeforeExpiry: r.hoursBeforeExpiry,
            discountPercent: r.discountPercent,
            isActive: r.isActive,
            updatedById: callerUserId,
          })),
        });
      }

      const savedRules = await tx.nearExpiryDiscountRule.findMany({
        where: { branchId: branch.id },
        orderBy: { hoursBeforeExpiry: 'desc' },
        select: {
          id: true,
          branchId: true,
          hoursBeforeExpiry: true,
          discountPercent: true,
          isActive: true,
          updatedById: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      return {
        branchId: branch.id,
        programEnabled: dto.programEnabled,
        applyToB2b: nextApplyToB2b,
        rules: savedRules,
      };
    });

    this.realtimeService.emitBranchUpdated({
      branchId: branch.id,
      action: 'updated',
    });

    return updated;
  }

  /**
   * Đọc cấu hình giảm giá cận date của chi nhánh để phục vụ tính giá (dùng được cả với prisma hoặc tx).
   */
  async loadBranchPricingConfig(
    branchId: string,
    client?: Prisma.TransactionClient | PrismaService,
  ): Promise<BranchNearExpiryConfigLike> {
    const db = (client ?? this.prisma) as any;

    if (!db?.branch?.findUnique) {
      return { programEnabled: false, applyToB2b: false, rules: [] };
    }

    const branch = await db.branch.findUnique({
      where: { id: branchId },
      select: {
        nearExpiryDiscountEnabled: true,
        nearExpiryApplyB2b: true,
      },
    });

    if (!branch || !branch.nearExpiryDiscountEnabled) {
      return {
        programEnabled: false,
        applyToB2b: Boolean(branch?.nearExpiryApplyB2b),
        rules: [],
      };
    }

    const rules = db?.nearExpiryDiscountRule?.findMany
      ? await db.nearExpiryDiscountRule.findMany({
          where: { branchId, isActive: true },
          orderBy: { hoursBeforeExpiry: 'asc' },
          select: {
            hoursBeforeExpiry: true,
            discountPercent: true,
            isActive: true,
          },
        })
      : [];

    return {
      programEnabled: true,
      applyToB2b: Boolean(branch.nearExpiryApplyB2b),
      rules,
    };
  }
}
