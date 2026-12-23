import {
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../prisma/prisma.service.js';
import { JwtStrategy } from '../../modules/auth/jwt.strategy.js';
import { BranchScopeGuard } from './branch-scope.guard.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';

function createMockContext(request: Record<string, any>): ExecutionContext {
  return {
    getHandler: () => (() => undefined),
    getClass: () => class DummyController {},
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('RBAC Guards (Phase 1: STAFF & B2B)', () => {
  it('BranchScopeGuard should block STAFF of branch A from accessing branch B via query, params, or body', () => {
    const guard = new BranchScopeGuard();

    expect(() =>
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-a', role: Role.STAFF, branchId: 'branch-a' },
          query: { branchId: 'branch-b' },
          params: {},
          body: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-a', role: Role.STAFF, branchId: 'branch-a' },
          query: {},
          params: { branchId: 'branch-b' },
          body: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-a', role: Role.STAFF, branchId: 'branch-a' },
          query: {},
          params: {},
          body: { branchId: 'branch-b' },
        }),
      ),
    ).toThrow(ForbiddenException);

    // Unassigned STAFF -> 403
    expect(() =>
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-x', role: Role.STAFF, branchId: null },
          query: {},
          params: {},
          body: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    // Same branch -> allowed and auto-bound
    const ownReq: Record<string, any> = {
      user: { userId: 'staff-a', role: Role.STAFF, branchId: 'branch-a' },
      query: {},
      params: {},
      body: {},
    };
    expect(guard.canActivate(createMockContext(ownReq))).toBe(true);
    expect(ownReq.query.branchId).toBe('branch-a');
    expect(ownReq.body.branchId).toBe('branch-a');
  });

  it('RolesGuard should block CUSTOMER/B2B from STAFF endpoints and block STAFF from ADMIN/BRANCH_MANAGER endpoints', () => {
    const reflector = {
      getAllAndOverride: vi.fn(),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    // Endpoint dành cho STAFF
    vi.mocked(reflector.getAllAndOverride).mockReturnValue([Role.STAFF]);
    expect(() =>
      guard.canActivate(
        createMockContext({ user: { userId: 'cust-1', role: Role.CUSTOMER } }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        createMockContext({ user: { userId: 'b2b-1', role: Role.B2B } }),
      ),
    ).toThrow(ForbiddenException);
    expect(
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-1', role: Role.STAFF, branchId: 'branch-a' },
        }),
      ),
    ).toBe(true);

    // Endpoint dành cho ADMIN / BRANCH_MANAGER
    vi.mocked(reflector.getAllAndOverride).mockReturnValue([
      Role.ADMIN,
      Role.BRANCH_MANAGER,
    ]);
    expect(() =>
      guard.canActivate(
        createMockContext({
          user: { userId: 'staff-1', role: Role.STAFF, branchId: 'branch-a' },
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('JwtAuthGuard (Phase 3) should block mustChangePassword users on normal endpoints and allow @AllowPendingPasswordChange endpoints', async () => {
    const reflector = {
      getAllAndOverride: vi.fn(),
    } as unknown as Reflector;

    class TestJwtAuthGuard extends JwtAuthGuard {
      override async canActivate(context: ExecutionContext): Promise<boolean> {
        // Bỏ qua passport verify để test trực tiếp logic chặn mustChangePassword của JwtAuthGuard
        const proto = Object.getPrototypeOf(JwtAuthGuard.prototype);
        const spy = vi.spyOn(proto, 'canActivate').mockResolvedValueOnce(true);
        try {
          return await super.canActivate(context);
        } finally {
          spy.mockRestore();
        }
      }
    }

    const guard = new TestJwtAuthGuard(reflector);

    // Endpoint thường -> bị chặn 403 khi mustChangePassword = true
    vi.mocked(reflector.getAllAndOverride).mockReturnValueOnce(false);
    await expect(
      guard.canActivate(
        createMockContext({
          user: {
            userId: 'b2b-1',
            role: Role.B2B,
            mustChangePassword: true,
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    // Endpoint @AllowPendingPasswordChange() (change-password / logout) -> cho phép
    vi.mocked(reflector.getAllAndOverride).mockReturnValueOnce(true);
    await expect(
      guard.canActivate(
        createMockContext({
          user: {
            userId: 'b2b-1',
            role: Role.B2B,
            mustChangePassword: true,
          },
        }),
      ),
    ).resolves.toBe(true);

    // User đã đổi mật khẩu (mustChangePassword = false) -> cho phép bình thường
    vi.mocked(reflector.getAllAndOverride).mockReturnValueOnce(false);
    await expect(
      guard.canActivate(
        createMockContext({
          user: {
            userId: 'b2b-1',
            role: Role.B2B,
            mustChangePassword: false,
          },
        }),
      ),
    ).resolves.toBe(true);
  });

  it('JwtStrategy.validate should immediately block locked accounts (isActive=false) even with valid existing JWT and sync DB branch/role', async () => {
    const prismaMock = {
      user: {
        findUnique: vi.fn(),
      },
    };
    const strategy = new JwtStrategy(prismaMock as unknown as PrismaService);

    // 1. Tài khoản đã bị khóa -> chặn ngay 403 kể cả khi JWT cũ vẫn còn hạn
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'staff-1',
      email: 'staff@cobibread.com',
      role: Role.STAFF,
      branchId: 'branch-a',
      isActive: false,
      mustChangePassword: false,
    });
    await expect(
      strategy.validate({
        sub: 'staff-1',
        email: 'staff@cobibread.com',
        role: Role.STAFF,
        branchId: 'branch-a',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. Tài khoản không tồn tại -> 401
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    await expect(
      strategy.validate({
        sub: 'missing-user',
        email: 'missing@cobibread.com',
        role: Role.STAFF,
        branchId: 'branch-a',
      }),
    ).rejects.toThrow(UnauthorizedException);

    // 3. Tài khoản đang hoạt động -> đồng bộ branchId & mustChangePassword từ DB
    prismaMock.user.findUnique.mockResolvedValueOnce({
      id: 'staff-1',
      email: 'staff@cobibread.com',
      role: Role.STAFF,
      branchId: 'branch-b',
      isActive: true,
      mustChangePassword: true,
    });
    const validated = await strategy.validate({
      sub: 'staff-1',
      email: 'staff@cobibread.com',
      role: Role.STAFF,
      branchId: 'branch-a',
      mustChangePassword: false,
    });
    expect(validated).toEqual({
      userId: 'staff-1',
      email: 'staff@cobibread.com',
      role: Role.STAFF,
      branchId: 'branch-b',
      mustChangePassword: true,
    });
  });

  it('RolesGuard should allow only BRANCH_MANAGER on manager-staff endpoints (STAFF/CUSTOMER/B2B/ADMIN -> 403)', () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue([Role.BRANCH_MANAGER]),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    expect(
      guard.canActivate(
        createMockContext({
          user: { userId: 'mgr-1', role: Role.BRANCH_MANAGER },
        }),
      ),
    ).toBe(true);

    for (const deniedRole of [
      Role.STAFF,
      Role.CUSTOMER,
      Role.B2B,
      Role.ADMIN,
    ]) {
      expect(() =>
        guard.canActivate(
          createMockContext({ user: { userId: 'u-1', role: deniedRole } }),
        ),
      ).toThrow(ForbiddenException);
    }
  });
});
