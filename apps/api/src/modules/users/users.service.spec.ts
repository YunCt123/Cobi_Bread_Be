import {
  BadRequestException,
  ConflictException,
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

  it('findAll should aggregate totalOrders and totalSpent excluding CANCELLED orders', async () => {
    prismaMock.user.count.mockResolvedValue(1);
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: 'cust-1',
        email: 'customer@cobibread.com',
        fullName: 'Customer',
        role: Role.CUSTOMER,
        orders: [
          { status: OrderStatus.DELIVERED, totalAmount: 100000 },
          { status: OrderStatus.CANCELLED, totalAmount: 50000 },
        ],
      },
    ]);

    const result = await service.findAll({ page: 1, limit: 10 });
    expect(result.data[0].totalOrders).toBe(2);
    expect(result.data[0].totalSpent).toBe(100000);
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

  it('updateBranch should throw NotFoundException if branch is missing', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'mgr-1', role: Role.BRANCH_MANAGER });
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
});
