import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  TEMP_PASSWORD_TTL_MS,
  generateStrongTempPassword,
} from '../../common/utils/password.util.js';
import {
  CreateManagerStaffDto,
  QueryManagerStaffDto,
  UpdateManagerStaffDto,
  UpdateManagerStaffStatusDto,
} from './dto/manager-staff.dto.js';

const STAFF_SELECT = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  role: true,
  branchId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

const STAFF_NOT_FOUND_MESSAGE = 'Không tìm thấy nhân viên trong chi nhánh của bạn';

@Injectable()
export class ManagerStaffService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveManagerBranchId(managerUserId: string): Promise<string> {
    const manager = await this.prisma.user.findUnique({
      where: { id: managerUserId },
      select: {
        id: true,
        role: true,
        branchId: true,
        isActive: true,
      },
    });

    if (!manager || manager.isActive === false) {
      throw new ForbiddenException(
        'Tài khoản quản lý không hợp lệ hoặc đã bị khóa',
      );
    }

    if (manager.role !== Role.BRANCH_MANAGER) {
      throw new ForbiddenException(
        'Chỉ quản lý chi nhánh mới có quyền quản lý nhân viên chi nhánh',
      );
    }

    if (!manager.branchId) {
      throw new ForbiddenException(
        'Quản lý chi nhánh chưa được gán vào chi nhánh nào',
      );
    }

    return manager.branchId;
  }

  private async findStaffInBranchOrThrow(
    staffId: string,
    managerUserId: string,
    managerBranchId: string,
  ) {
    if (staffId === managerUserId) {
      throw new NotFoundException(STAFF_NOT_FOUND_MESSAGE);
    }

    const staff = await this.prisma.user.findFirst({
      where: {
        id: staffId,
        role: Role.STAFF,
        branchId: managerBranchId,
      },
      select: STAFF_SELECT,
    });

    if (!staff) {
      throw new NotFoundException(STAFF_NOT_FOUND_MESSAGE);
    }

    return staff;
  }

  async listStaff(managerUserId: string, query: QueryManagerStaffDto) {
    const managerBranchId = await this.resolveManagerBranchId(managerUserId);

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {
      role: Role.STAFF,
      branchId: managerBranchId,
      ...(query.isActive !== undefined && { isActive: query.isActive }),
    };

    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [total, data] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: STAFF_SELECT,
      }),
    ]);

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

  async createStaff(managerUserId: string, dto: CreateManagerStaffDto) {
    const managerBranchId = await this.resolveManagerBranchId(managerUserId);

    const fullName = dto.fullName.trim();
    const email = dto.email.trim().toLowerCase();
    const phone = dto.phone?.trim() ? dto.phone.trim() : null;
    const rawPassword = dto.password;

    if (!rawPassword || rawPassword.length < 8) {
      throw new BadRequestException('Mật khẩu phải có ít nhất 8 ký tự');
    }

    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Email đã được sử dụng trong hệ thống');
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(rawPassword, salt);

    // Ép cứng role = STAFF và branchId = chi nhánh của manager, bỏ qua mọi giá trị client gửi
    return this.prisma.user.create({
      data: {
        fullName,
        email,
        phone,
        passwordHash,
        role: Role.STAFF,
        branchId: managerBranchId,
        isActive: true,
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
      },
      select: STAFF_SELECT,
    });
  }

  async updateStaff(
    managerUserId: string,
    staffId: string,
    dto: UpdateManagerStaffDto,
  ) {
    const managerBranchId = await this.resolveManagerBranchId(managerUserId);

    if (dto.fullName === undefined && dto.phone === undefined) {
      throw new BadRequestException(
        'Vui lòng cung cấp ít nhất một trường cần cập nhật (fullName hoặc phone)',
      );
    }

    await this.findStaffInBranchOrThrow(staffId, managerUserId, managerBranchId);

    return this.prisma.user.update({
      where: { id: staffId },
      data: {
        ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
        ...(dto.phone !== undefined && {
          phone: dto.phone?.trim() ? dto.phone.trim() : null,
        }),
      },
      select: STAFF_SELECT,
    });
  }

  async updateStaffStatus(
    managerUserId: string,
    staffId: string,
    dto: UpdateManagerStaffStatusDto,
  ) {
    const managerBranchId = await this.resolveManagerBranchId(managerUserId);

    await this.findStaffInBranchOrThrow(staffId, managerUserId, managerBranchId);

    return this.prisma.user.update({
      where: { id: staffId },
      data: {
        isActive: dto.isActive,
      },
      select: STAFF_SELECT,
    });
  }

  async resetStaffPassword(managerUserId: string, staffId: string) {
    const managerBranchId = await this.resolveManagerBranchId(managerUserId);

    await this.findStaffInBranchOrThrow(staffId, managerUserId, managerBranchId);

    const temporaryPassword = generateStrongTempPassword(14);
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(temporaryPassword, salt);
    const tempPasswordExpiresAt = new Date(Date.now() + TEMP_PASSWORD_TTL_MS);

    await this.prisma.user.update({
      where: { id: staffId },
      data: {
        passwordHash,
        mustChangePassword: true,
        tempPasswordExpiresAt,
      },
    });

    return {
      temporaryPassword,
      mustChangePassword: true,
      tempPasswordExpiresAt,
    };
  }
}
