import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { OrderStatus, Prisma, Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  CreateManagerDto,
  CreateUserDto,
  QueryUsersDto,
  UpdateProfileDto,
  UpdateUserBranchDto,
  UpdateUserDto,
  UpdateUserStatusDto,
} from './dto/user.dto.js';

const BRANCH_REQUIRED_ROLES = new Set<Role>([Role.BRANCH_MANAGER, Role.STAFF]);

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(
    query: QueryUsersDto,
    callerRole?: Role,
    callerBranchId?: string | null,
  ) {
    const { role, search, branchId, page = 1, limit = 20 } = query;

    const where: Prisma.UserWhereInput = {};

    if (callerRole === Role.BRANCH_MANAGER) {
      if (!callerBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán vào chi nhánh nào');
      }
      if (branchId && branchId !== callerBranchId) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chỉ có quyền xem nhân viên thuộc chi nhánh của mình',
        );
      }
      if (role && role !== Role.STAFF) {
        throw new ForbiddenException(
          'Quản lý chi nhánh chỉ có quyền xem danh sách nhân viên (STAFF) thuộc chi nhánh mình',
        );
      }
      where.branchId = callerBranchId;
      where.role = Role.STAFF;
    } else {
      if (role) {
        where.role = role;
      }

      if (branchId === 'UNASSIGNED') {
        where.branchId = null;
      } else if (branchId) {
        where.branchId = branchId;
      }
    }

    if (search && search.trim() !== '') {
      const term = search.trim();
      where.OR = [
        { email: { contains: term, mode: 'insensitive' } },
        { fullName: { contains: term, mode: 'insensitive' } },
        { phone: { contains: term, mode: 'insensitive' } },
      ];
    }

    const skip = (page - 1) * limit;

    const countWhere: Prisma.UserWhereInput = { ...where };
    if (callerRole !== Role.BRANCH_MANAGER) {
      delete countWhere.role;
    }
    const [total, users, roleGroupRows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          isActive: true,
          addresses: true,
          role: true,
          branchId: true,
          branch: {
            select: {
              id: true,
              name: true,
              nameEn: true,
              city: true,
              cityEn: true,
            },
          },
          orders: {
            select: {
              status: true,
              totalAmount: true,
            },
          },
          createdAt: true,
        },
      }),
      this.prisma.user.groupBy({
        by: ['role'],
        where: countWhere,
        _count: { _all: true },
      }),
    ]);

    const data = users.map((u) => {
      const totalOrders = u.orders.length;
      const totalSpent = u.orders
        .filter((o) => o.status !== OrderStatus.CANCELLED)
        .reduce((sum, o) => sum + o.totalAmount, 0);

      const { orders: _, ...userWithoutOrders } = u;

      return {
        ...userWithoutOrders,
        totalOrders,
        totalSpent,
      };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        roleCounts: {
          ALL: roleGroupRows.reduce((sum, g) => sum + g._count._all, 0),
          [Role.ADMIN]: 0,
          [Role.BRANCH_MANAGER]: 0,
          [Role.STAFF]: 0,
          [Role.B2B]: 0,
          [Role.CUSTOMER]: 0,
          ...Object.fromEntries(
            roleGroupRows.map((g) => [g.role, g._count._all]),
          ),
        },
      },
    };
  }

  async createUser(dto: CreateUserDto) {
    const email = dto.email.toLowerCase().trim();
    const targetRole = dto.role ?? Role.BRANCH_MANAGER;
    const normalizedBranchId = dto.branchId?.trim() || null;

    if (BRANCH_REQUIRED_ROLES.has(targetRole) && !normalizedBranchId) {
      throw new BadRequestException(
        `Tài khoản ${targetRole} bắt buộc phải được gán branchId`,
      );
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException(`Email '${email}' đã tồn tại trong hệ thống`);
    }

    if (normalizedBranchId) {
      const branch = await this.prisma.branch.findUnique({
        where: { id: normalizedBranchId },
      });
      if (!branch) {
        throw new NotFoundException(
          `Không tìm thấy chi nhánh với ID: ${normalizedBranchId}`,
        );
      }
    }

    const rawPassword = dto.password?.trim() || '123456';
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(rawPassword, salt);

    return this.prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: dto.fullName.trim(),
        phone: dto.phone?.trim() || null,
        role: targetRole,
        branchId: BRANCH_REQUIRED_ROLES.has(targetRole)
          ? normalizedBranchId
          : null,
        isActive: dto.isActive ?? true,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
        createdAt: true,
      },
    });
  }

  async createManager(dto: CreateManagerDto) {
    return this.createUser({
      ...dto,
      role: Role.BRANCH_MANAGER,
    });
  }

  async updateUser(id: string, dto: UpdateUserDto) {
    const existing = await this.prisma.user.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy người dùng với ID: ${id}`);
    }

    const nextRole = dto.role ?? existing.role;
    const nextBranchId =
      dto.branchId !== undefined
        ? dto.branchId?.trim() || null
        : existing.branchId;

    if (BRANCH_REQUIRED_ROLES.has(nextRole) && !nextBranchId) {
      throw new BadRequestException(
        `Tài khoản ${nextRole} bắt buộc phải được gán branchId`,
      );
    }

    const effectiveBranchId = BRANCH_REQUIRED_ROLES.has(nextRole)
      ? nextBranchId
      : null;

    if (effectiveBranchId) {
      const branch = await this.prisma.branch.findUnique({
        where: { id: effectiveBranchId },
      });
      if (!branch) {
        throw new NotFoundException(
          `Không tìm thấy chi nhánh với ID: ${effectiveBranchId}`,
        );
      }
    }

    return this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
        ...(dto.phone !== undefined && { phone: dto.phone?.trim() || null }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        role: nextRole,
        branchId: effectiveBranchId,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
        createdAt: true,
      },
    });
  }

  async updateStatus(id: string, dto: UpdateUserStatusDto) {
    const existing = await this.prisma.user.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Không tìm thấy người dùng với ID: ${id}`);
    }

    return this.prisma.user.update({
      where: { id },
      data: {
        isActive: dto.isActive,
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
          },
        },
        createdAt: true,
      },
    });
  }

  async updateBranch(id: string, dto: UpdateUserBranchDto) {
    const branchId = dto.branchId.trim();
    const [existing, branch] = await Promise.all([
      this.prisma.user.findUnique({ where: { id } }),
      this.prisma.branch.findUnique({ where: { id: branchId } }),
    ]);

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy người dùng với ID: ${id}`);
    }

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${branchId}`,
      );
    }

    return this.prisma.user.update({
      where: { id },
      data: {
        branchId,
        ...(existing.role === Role.CUSTOMER && {
          role: Role.BRANCH_MANAGER,
        }),
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
            cityEn: true,
          },
        },
        createdAt: true,
      },
    });
  }

  async remove(id: string, currentUserId?: string) {
    if (currentUserId && id === currentUserId) {
      throw new BadRequestException(
        'Không thể tự xóa tài khoản quản trị đang đăng nhập',
      );
    }

    const existing = await this.prisma.user.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundException(`Không tìm thấy người dùng với ID: ${id}`);
    }

    await this.prisma.user.delete({
      where: { id },
    });

    return {
      deleted: true,
      id,
    };
  }

  async getMyProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        addresses: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            address: true,
            addressEn: true,
            city: true,
            cityEn: true,
            openHours: true,
            phone: true,
          },
        },
        orders: {
          select: {
            status: true,
            totalAmount: true,
          },
        },
        createdAt: true,
      },
    });

    if (!user) {
      throw new NotFoundException('Không tìm thấy thông tin người dùng');
    }

    const totalOrders = user.orders.length;
    const totalSpent = user.orders
      .filter((o) => o.status !== OrderStatus.CANCELLED)
      .reduce((sum, o) => sum + o.totalAmount, 0);

    const { orders: _, ...profile } = user;

    return {
      ...profile,
      totalOrders,
      totalSpent,
    };
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!existing) {
      throw new NotFoundException('Không tìm thấy thông tin người dùng');
    }

    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
        ...(dto.phone !== undefined && {
          phone: dto.phone?.trim() || null,
        }),
        ...(dto.addresses !== undefined && {
          addresses: dto.addresses,
        }),
      },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        isActive: true,
        addresses: true,
        role: true,
        branchId: true,
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
          },
        },
        createdAt: true,
      },
    });
  }
}
