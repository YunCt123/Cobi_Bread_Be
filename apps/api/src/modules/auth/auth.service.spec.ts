import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/auth.dto.js';

describe('AuthService & RegisterDto (BE-3)', () => {
  let service: AuthService;
  let prismaMock: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
  };
  let jwtMock: {
    signAsync: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prismaMock = {
      user: {
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
    };
    jwtMock = {
      signAsync: vi.fn().mockResolvedValue('mock-jwt-token'),
    };
    service = new AuthService(prismaMock as any, jwtMock as any);
  });

  it('ValidationPipe({ whitelist: true }) should preserve phone in RegisterDto', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const dto = (await pipe.transform(
      {
        email: 'khach@cobibread.vn',
        password: 'password123',
        fullName: 'Nguyễn Văn B',
        phone: '0909123456',
        extraField: 'strip-me',
      },
      { type: 'body', metatype: RegisterDto },
    )) as Record<string, unknown>;

    expect(dto.phone).toBe('0909123456');
    expect(dto.extraField).toBeUndefined();
  });

  it('register should persist phone immediately to DB and return user with phone', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockImplementation(async ({ data }) => ({
      id: 'user-new-1',
      email: data.email,
      fullName: data.fullName,
      phone: data.phone,
      isActive: true,
      addresses: null,
      role: data.role,
      branchId: null,
      createdAt: new Date('2026-12-10T07:00:00.000Z'),
    }));

    const res = await service.register({
      email: 'Khach@CobiBread.vn ',
      password: 'password123',
      fullName: ' Nguyễn Văn B ',
      phone: ' 0909123456 ',
    });

    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'khach@cobibread.vn',
          fullName: 'Nguyễn Văn B',
          phone: '0909123456',
          role: Role.CUSTOMER,
        }),
      }),
    );
    expect(res.user.phone).toBe('0909123456');
  });

  it('register should default phone to null when omitted and throw 409 on duplicate email', async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    prismaMock.user.create.mockResolvedValueOnce({
      id: 'user-2',
      email: 'no-phone@cobibread.vn',
      fullName: 'No Phone',
      phone: null,
      isActive: true,
      addresses: null,
      role: Role.CUSTOMER,
      branchId: null,
      createdAt: new Date(),
    });

    const res = await service.register({
      email: 'no-phone@cobibread.vn',
      password: 'password123',
      fullName: 'No Phone',
    });
    expect(res.user.phone).toBeNull();

    prismaMock.user.findUnique.mockResolvedValueOnce({ id: 'existing-user' });
    await expect(
      service.register({
        email: 'no-phone@cobibread.vn',
        password: 'password123',
        fullName: 'Dup',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it.each(['ADMIN', 'BRANCH_MANAGER', 'STAFF', 'B2B'])(
    'public register should strip attempted role escalation (%s) and always create CUSTOMER',
    async (attemptedRole) => {
      const pipe = new ValidationPipe({ whitelist: true, transform: true });
      const sanitized = (await pipe.transform(
        {
          email: 'hacker@cobibread.vn',
          password: 'password123',
          fullName: 'Public User',
          role: attemptedRole,
          branchId: 'branch-a',
        },
        { type: 'body', metatype: RegisterDto },
      )) as Record<string, unknown>;

      expect(sanitized.role).toBeUndefined();
      expect(sanitized.branchId).toBeUndefined();

      prismaMock.user.findUnique.mockResolvedValueOnce(null);
      prismaMock.user.create.mockImplementationOnce(async ({ data }) => ({
        id: 'user-safe',
        email: data.email,
        fullName: data.fullName,
        phone: data.phone,
        isActive: true,
        addresses: null,
        role: data.role,
        branchId: null,
        createdAt: new Date(),
      }));

      const res = await service.register(sanitized as unknown as RegisterDto);
      expect(res.user.role).toBe(Role.CUSTOMER);
      expect(prismaMock.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role: Role.CUSTOMER,
          }),
        }),
      );
    },
  );

  it('login with valid temporary password should return mustChangePassword: true and reject expired temp password (>7 days)', async () => {
    const passwordHash = await bcrypt.hash('TempPass!2026', 10);

    // 1. Valid temp password (expires in future)
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'b2b-1',
      email: 'partner@sunrise.vn',
      passwordHash,
      fullName: 'Trần B',
      role: Role.B2B,
      branchId: null,
      isActive: true,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
      branch: null,
    });

    const loginRes = await service.login({
      email: 'partner@sunrise.vn',
      password: 'TempPass!2026',
    });
    expect(loginRes.mustChangePassword).toBe(true);
    expect(jwtMock.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 'b2b-1',
        role: Role.B2B,
        mustChangePassword: true,
      }),
    );

    // 2. Expired temp password -> 401 UnauthorizedException
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'b2b-1',
      email: 'partner@sunrise.vn',
      passwordHash,
      fullName: 'Trần B',
      role: Role.B2B,
      branchId: null,
      isActive: true,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() - 1000),
      branch: null,
    });

    await expect(
      service.login({
        email: 'partner@sunrise.vn',
        password: 'TempPass!2026',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('changePassword should clear mustChangePassword & tempPasswordExpiresAt and issue unlocked JWT', async () => {
    const oldHash = await bcrypt.hash('TempPass!2026', 10);

    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'b2b-1',
      email: 'partner@sunrise.vn',
      passwordHash: oldHash,
      fullName: 'Trần B',
      role: Role.B2B,
      branchId: null,
      isActive: true,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      branch: null,
    });
    prismaMock.user.update.mockImplementationOnce(async ({ data }) => ({
      id: 'b2b-1',
      email: 'partner@sunrise.vn',
      passwordHash: data.passwordHash,
      fullName: 'Trần B',
      role: Role.B2B,
      branchId: null,
      isActive: true,
      mustChangePassword: data.mustChangePassword,
      tempPasswordExpiresAt: data.tempPasswordExpiresAt,
      branch: null,
    }));

    const changed = await service.changePassword('b2b-1', {
      currentPassword: 'TempPass!2026',
      newPassword: 'MyNewPassword#2026',
    });

    expect(changed.mustChangePassword).toBe(false);
    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'b2b-1' },
        data: expect.objectContaining({
          mustChangePassword: false,
          tempPasswordExpiresAt: null,
        }),
      }),
    );
    expect(jwtMock.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        sub: 'b2b-1',
        mustChangePassword: false,
      }),
    );

    // Same password -> 400
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'b2b-1',
      email: 'partner@sunrise.vn',
      passwordHash: oldHash,
      isActive: true,
      mustChangePassword: true,
      tempPasswordExpiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    });
    await expect(
      service.changePassword('b2b-1', {
        currentPassword: 'TempPass!2026',
        newPassword: 'TempPass!2026',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
