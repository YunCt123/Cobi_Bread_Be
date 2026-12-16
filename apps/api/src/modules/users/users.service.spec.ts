import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsersService } from './users.service.js';

describe('UsersService', () => {
  let service: UsersService;
  let prismaMock: {
    user: {
      count: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      groupBy: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    branch: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  beforeEach(() => {
    prismaMock = {
      user: {
        count: vi.fn(),
        findMany: vi.fn(),
        groupBy: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      branch: {
        findUnique: vi.fn(),
      },
    };
    service = new UsersService(prismaMock as any);
  });

  it('findAll should return real users with branch info, hide passwordHash, and compute totals', async () => {
    prismaMock.user.count.mockResolvedValue(1);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: 'cust-1',
        email: 'customer@cobibread.com',
        fullName: 'Customer',
        phone: '0909888777',
        isActive: true,
        addresses: [],
        role: Role.CUSTOMER,
        branchId: null,
        branch: null,
        orders: [
          { status: OrderStatus.DELIVERED, totalAmount: 100000 },
          { status: OrderStatus.CANCELLED, totalAmount: 50000 },
        ],
        createdAt: new Date(),
      },
    ]);

    const result = await service.findAll({
      role: Role.CUSTOMER,
      search: 'customer',
      page: 1,
      limit: 10,
    });

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: Role.CUSTOMER,
          OR: expect.any(Array),
        }),
        select: expect.not.objectContaining({ passwordHash: true }),
      }),
    );
    expect(result.data[0].totalOrders).toBe(2);
    expect(result.data[0].totalSpent).toBe(100000);
    expect(result.data[0]).not.toHaveProperty('passwordHash');
  });

  it('createUser should allow creating ADMIN without branchId', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: 'admin-2',
      email: 'ops@cobibread.com',
      fullName: 'Ops Admin',
      role: Role.ADMIN,
      branchId: null,
      isActive: true,
    });

    const user = await service.createUser({
      email: 'ops@cobibread.com',
      fullName: 'Ops Admin',
      role: Role.ADMIN,
    });

    expect(user.role).toBe(Role.ADMIN);
    expect(user.branchId).toBeNull();
  });

  it('createUser should require branchId when role is BRANCH_MANAGER', async () => {
    await expect(
      service.createUser({
        email: 'mgr@cobibread.com',
        fullName: 'Manager',
        role: Role.BRANCH_MANAGER,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('createUser should throw ConflictException when email already exists', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'existing-id' });

    await expect(
      service.createUser({
        email: 'dup@cobibread.com',
        fullName: 'Dup',
        role: Role.ADMIN,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('updateStatus should lock or unlock user and throw NotFoundException if missing', async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.updateStatus('missing', { isActive: false }),
    ).rejects.toThrow(NotFoundException);

    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'cust-1',
      isActive: true,
    });
    prismaMock.user.update.mockResolvedValueOnce({
      id: 'cust-1',
      isActive: false,
    });

    const updated = await service.updateStatus('cust-1', { isActive: false });
    expect(updated.isActive).toBe(false);
  });

  it('updateBranch should throw NotFoundException if branch is missing', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'mgr-1',
      role: Role.BRANCH_MANAGER,
    });
    prismaMock.branch.findUnique.mockResolvedValue(null);

    await expect(
      service.updateBranch('mgr-1', { branchId: 'missing-branch' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('remove should prevent admin from deleting themselves', async () => {
    await expect(service.remove('admin-1', 'admin-1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('remove should delete user cleanly', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'cust-1' });
    prismaMock.user.delete.mockResolvedValue({ id: 'cust-1' });

    const res = await service.remove('cust-1', 'admin-1');
    expect(res).toEqual({ deleted: true, id: 'cust-1' });
  });

  it('getMyProfile and updateMyProfile should return and update profile fields', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'cust-1',
      email: 'customer@cobibread.com',
      fullName: 'Khách hàng',
      phone: '0909888777',
      orders: [{ status: OrderStatus.DELIVERED, totalAmount: 50000 }],
    });

    const profile = await service.getMyProfile('cust-1');
    expect(profile.totalOrders).toBe(1);
    expect(profile.totalSpent).toBe(50000);

    prismaMock.user.update.mockResolvedValue({
      id: 'cust-1',
      fullName: 'Khách hàng VIP',
      phone: '0909000111',
    });
    const updated = await service.updateMyProfile('cust-1', {
      fullName: 'Khách hàng VIP',
      phone: '0909000111',
    });
    expect(updated.fullName).toBe('Khách hàng VIP');
  });

  it('createUser & updateUser should require branchId for STAFF and roleCounts should include all 5 roles', async () => {
    await expect(
      service.createUser({
        email: 'staff@cobibread.com',
        fullName: 'Nhân viên A',
        role: Role.STAFF,
      }),
    ).rejects.toThrow(BadRequestException);

    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    prismaMock.branch.findUnique.mockResolvedValueOnce({ id: 'branch-a' });
    prismaMock.user.create.mockResolvedValueOnce({
      id: 'staff-1',
      email: 'staff@cobibread.com',
      fullName: 'Nhân viên A',
      role: Role.STAFF,
      branchId: 'branch-a',
      isActive: true,
    });

    const created = await service.createUser({
      email: 'staff@cobibread.com',
      fullName: 'Nhân viên A',
      role: Role.STAFF,
      branchId: 'branch-a',
    });
    expect(created.role).toBe(Role.STAFF);
    expect(created.branchId).toBe('branch-a');

    // updateUser clearing branchId for STAFF -> 400
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'staff-1',
      role: Role.STAFF,
      branchId: 'branch-a',
    });
    await expect(
      service.updateUser('staff-1', { branchId: null }),
    ).rejects.toThrow(BadRequestException);

    // roleCounts includes STAFF and B2B even when 0
    prismaMock.user.count.mockResolvedValueOnce(2);
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    prismaMock.user.groupBy.mockResolvedValueOnce([
      { role: Role.STAFF, _count: { _all: 1 } },
      { role: Role.B2B, _count: { _all: 1 } },
    ]);
    const list = await service.findAll({ role: Role.B2B }, Role.ADMIN, null);
    expect(list.meta.roleCounts).toEqual({
      ALL: 2,
      ADMIN: 0,
      BRANCH_MANAGER: 0,
      STAFF: 1,
      B2B: 1,
      CUSTOMER: 0,
    });
  });

  it('findAll for BRANCH_MANAGER should only return STAFF of own branch and forbid other branches/roles', async () => {
    prismaMock.user.count.mockResolvedValueOnce(1);
    prismaMock.user.findMany.mockResolvedValueOnce([]);
    prismaMock.user.groupBy.mockResolvedValueOnce([
      { role: Role.STAFF, _count: { _all: 1 } },
    ]);

    await service.findAll({}, Role.BRANCH_MANAGER, 'branch-a');
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: 'branch-a',
          role: Role.STAFF,
        }),
      }),
    );

    await expect(
      service.findAll({ branchId: 'branch-b' }, Role.BRANCH_MANAGER, 'branch-a'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.findAll({ role: Role.ADMIN }, Role.BRANCH_MANAGER, 'branch-a'),
    ).rejects.toThrow(ForbiddenException);
  });
});
