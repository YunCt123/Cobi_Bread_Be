import { ConflictException, ValidationPipe } from '@nestjs/common';
import { Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import { RegisterDto } from './dto/auth.dto.js';

describe('AuthService & RegisterDto (BE-3)', () => {
  let service: AuthService;
  let prismaMock: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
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
});
