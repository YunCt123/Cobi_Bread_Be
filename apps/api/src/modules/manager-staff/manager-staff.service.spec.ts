import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  CreateManagerStaffDto,
  UpdateManagerStaffDto,
} from './dto/manager-staff.dto.js';
import { ManagerStaffService } from './manager-staff.service.js';

describe('ManagerStaffService (Mục A)', () => {
  let service: ManagerStaffService;
  let prismaMock: any;

  const managerId = 'manager-q7';
  const branchA = 'branch-q7';
  const now = new Date('2026-12-24T01:00:00.000Z');

  beforeEach(() => {
    prismaMock = {
      user: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        findMany: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
    };
    service = new ManagerStaffService(prismaMock as unknown as PrismaService);
  });

  it('1. Manager tạo staff thành công, bỏ qua role/branchId giả mạo từ payload và ép cứng STAFF + chi nhánh manager', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const transformed = (await pipe.transform(
      {
        fullName: '  Nguyễn Minh Quân  ',
        email: '  Staff.Q7@CobiBread.com ',
        phone: ' +84901234567 ',
        password: 'StrongPassword@123',
        role: Role.ADMIN,
        branchId: 'branch-other',
      },
      { type: 'body', metatype: CreateManagerStaffDto },
    )) as CreateManagerStaffDto;

    expect((transformed as any).role).toBeUndefined();
    expect((transformed as any).branchId).toBeUndefined();

    prismaMock.user.findUnique
      .mockResolvedValueOnce({
        id: managerId,
        role: Role.BRANCH_MANAGER,
        branchId: branchA,
        isActive: true,
      })
      .mockResolvedValueOnce(null);

    prismaMock.user.create.mockImplementation(async ({ data, select }: any) => ({
      id: 'staff-new-1',
      fullName: data.fullName,
      email: data.email,
      phone: data.phone,
      role: data.role,
      branchId: data.branchId,
      isActive: data.isActive,
      createdAt: now,
      updatedAt: now,
      _select: select,
    }));

    const created: any = await service.createStaff(managerId, transformed);

    expect(created.role).toBe(Role.STAFF);
    expect(created.branchId).toBe(branchA);
    expect(created.email).toBe('staff.q7@cobibread.com');
    expect(created.fullName).toBe('Nguyễn Minh Quân');
    expect(created.phone).toBe('+84901234567');
    expect(created.passwordHash).toBeUndefined();

    const createCall = prismaMock.user.create.mock.calls[0][0];
    expect(createCall.data.role).toBe(Role.STAFF);
    expect(createCall.data.branchId).toBe(branchA);
    expect(createCall.data.mustChangePassword).toBe(false);
    expect(
      await bcrypt.compare('StrongPassword@123', createCall.data.passwordHash),
    ).toBe(true);
  });

  it('2. Manager chỉ thấy STAFF thuộc chi nhánh mình, hỗ trợ search, filter isActive và pagination', async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: managerId,
      role: Role.BRANCH_MANAGER,
      branchId: branchA,
      isActive: true,
    });
    prismaMock.user.count.mockResolvedValueOnce(1);
    prismaMock.user.findMany.mockResolvedValueOnce([
      {
        id: 'staff-1',
        fullName: 'Trần Bảo An',
        email: 'an.staff@cobibread.com',
        phone: '0901112222',
        role: Role.STAFF,
        branchId: branchA,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const result = await service.listStaff(managerId, {
      search: 'Bảo An',
      isActive: true,
      page: 1,
      limit: 10,
    });

    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: Role.STAFF,
          branchId: branchA,
          isActive: true,
          OR: expect.any(Array),
        }),
        skip: 0,
        take: 10,
      }),
    );
    expect(result.data).toHaveLength(1);
    expect(result.data[0].updatedAt).toEqual(now);
    expect((result.data[0] as any).passwordHash).toBeUndefined();
    expect(result.meta).toEqual({
      total: 1,
      page: 1,
      limit: 10,
      totalPages: 1,
    });
  });

  it('3. Manager sửa, khóa/mở và reset mật khẩu STAFF chi nhánh mình thành công; mật khẩu tạm mới đăng nhập được, mật khẩu cũ hết hiệu lực', async () => {
    const oldPasswordHash = await bcrypt.hash('OldPassword@123', 10);

    // 3a. Update fullName & phone
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: managerId,
      role: Role.BRANCH_MANAGER,
      branchId: branchA,
      isActive: true,
    });
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'staff-1',
      role: Role.STAFF,
      branchId: branchA,
    });
    prismaMock.user.update.mockResolvedValueOnce({
      id: 'staff-1',
      fullName: 'Trần Bảo An Updated',
      email: 'an.staff@cobibread.com',
      phone: '0909998888',
      role: Role.STAFF,
      branchId: branchA,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });

    const updated = await service.updateStaff(managerId, 'staff-1', {
      fullName: 'Trần Bảo An Updated',
      phone: '0909998888',
    });
    expect(updated.fullName).toBe('Trần Bảo An Updated');
    expect(updated.phone).toBe('0909998888');

    // 3b. Empty PATCH -> 400
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: managerId,
      role: Role.BRANCH_MANAGER,
      branchId: branchA,
      isActive: true,
    });
    await expect(service.updateStaff(managerId, 'staff-1', {})).rejects.toThrow(
      BadRequestException,
    );

    // 3c. Lock status
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: managerId,
      role: Role.BRANCH_MANAGER,
      branchId: branchA,
      isActive: true,
    });
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'staff-1',
      role: Role.STAFF,
      branchId: branchA,
    });
    prismaMock.user.update.mockResolvedValueOnce({
      id: 'staff-1',
      isActive: false,
      role: Role.STAFF,
      branchId: branchA,
    });

    const locked = await service.updateStaffStatus(managerId, 'staff-1', {
      isActive: false,
    });
    expect(locked.isActive).toBe(false);

    // 3d. Reset password -> temporaryPassword mạnh, mustChangePassword=true, +7 ngày, thay thế mật khẩu cũ
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: managerId,
      role: Role.BRANCH_MANAGER,
      branchId: branchA,
      isActive: true,
    });
    prismaMock.user.findFirst.mockResolvedValueOnce({
      id: 'staff-1',
      role: Role.STAFF,
      branchId: branchA,
    });
    prismaMock.user.update.mockResolvedValueOnce({ id: 'staff-1' });

    const beforeReset = Date.now();
    const resetRes = await service.resetStaffPassword(managerId, 'staff-1');

    expect(resetRes.temporaryPassword.length).toBeGreaterThanOrEqual(8);
    expect(resetRes.mustChangePassword).toBe(true);
    expect(resetRes.tempPasswordExpiresAt.getTime()).toBeGreaterThanOrEqual(
      beforeReset + 6.9 * 24 * 60 * 60 * 1000,
    );

    const resetUpdateCall = prismaMock.user.update.mock.calls.at(-1)[0];
    expect(resetUpdateCall.data.mustChangePassword).toBe(true);
    expect(resetUpdateCall.data.tempPasswordExpiresAt).toBeInstanceOf(Date);
    expect(
      await bcrypt.compare(
        resetRes.temporaryPassword,
        resetUpdateCall.data.passwordHash,
      ),
    ).toBe(true);
    expect(
      await bcrypt.compare(
        'OldPassword@123',
        resetUpdateCall.data.passwordHash,
      ),
    ).toBe(false);
    expect(resetUpdateCall.data.passwordHash).not.toBe(oldPasswordHash);
  });

  it('4. Manager thao tác STAFF chi nhánh khác, CUSTOMER, manager khác hoặc chính mình -> 404 thống nhất', async () => {
    const setupManager = () =>
      prismaMock.user.findUnique.mockResolvedValueOnce({
        id: managerId,
        role: Role.BRANCH_MANAGER,
        branchId: branchA,
        isActive: true,
      });

    // Chính manager -> 404 (không query findFirst)
    setupManager();
    await expect(
      service.updateStaffStatus(managerId, managerId, { isActive: false }),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();

    // Staff chi nhánh khác / Customer / Manager khác -> findFirst({ id, role: STAFF, branchId }) trả null -> 404
    setupManager();
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.updateStaff(managerId, 'staff-branch-b', { fullName: 'Test' }),
    ).rejects.toThrow(NotFoundException);

    setupManager();
    prismaMock.user.findFirst.mockResolvedValueOnce(null);
    await expect(
      service.resetStaffPassword(managerId, 'customer-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('5. Manager chưa gán chi nhánh bị chặn 403', async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'manager-unassigned',
      role: Role.BRANCH_MANAGER,
      branchId: null,
      isActive: true,
    });

    await expect(
      service.listStaff('manager-unassigned', {}),
    ).rejects.toThrow(ForbiddenException);
  });

  it('6. Email trùng trả 409; dữ liệu sai format trả 400 qua ValidationPipe', async () => {
    // Email trùng -> 409
    prismaMock.user.findUnique
      .mockResolvedValueOnce({
        id: managerId,
        role: Role.BRANCH_MANAGER,
        branchId: branchA,
        isActive: true,
      })
      .mockResolvedValueOnce({ id: 'existing-user-id' });

    await expect(
      service.createStaff(managerId, {
        fullName: 'Nhân viên mới',
        email: 'dup@cobibread.com',
        password: 'ValidPassword@1',
      }),
    ).rejects.toThrow(ConflictException);

    // Sai format DTO -> 400 (mật khẩu < 8 ký tự, SĐT sai, email sai)
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    await expect(
      pipe.transform(
        {
          fullName: 'A',
          email: 'not-an-email',
          phone: '123',
          password: 'short',
        },
        { type: 'body', metatype: CreateManagerStaffDto },
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      pipe.transform(
        { phone: 'abc-invalid' },
        { type: 'body', metatype: UpdateManagerStaffDto },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
