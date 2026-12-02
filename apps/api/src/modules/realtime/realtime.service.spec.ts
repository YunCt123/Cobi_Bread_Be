import { Logger } from '@nestjs/common';
import { Role } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimeGateway } from './realtime.gateway.js';
import { RealtimeService } from './realtime.service.js';

describe('RealtimeService & RealtimeGateway', () => {
  let service: RealtimeService;
  let emitMock: ReturnType<typeof vi.fn>;
  let toMock: ReturnType<typeof vi.fn>;
  let serverMock: { to: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    service = new RealtimeService();
    emitMock = vi.fn();
    toMock = vi.fn(() => ({ emit: emitMock }));
    serverMock = { to: toMock };
    vi.restoreAllMocks();
  });

  it('emitToRooms should safely no-op before Socket.IO server is initialized', () => {
    expect(() =>
      service.emitInventoryUpdated({
        branchId: 'branch-q7',
        productId: 'prod-1',
        action: 'updated',
      }),
    ).not.toThrow();
  });

  it('emitToRooms should catch and warn instead of throwing if server.to throws', () => {
    const warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    service.setServer({
      to: vi.fn(() => {
        throw new Error('Socket error');
      }),
    } as any);

    expect(() =>
      service.emitProductUpdated({ productId: 'prod-1', action: 'updated' }),
    ).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('helper emit methods should route events to exact target rooms', () => {
    service.setServer(serverMock as any);

    service.emitInventoryUpdated({
      branchId: 'branch-q7',
      productId: 'prod-1',
      action: 'received',
    });
    expect(toMock).toHaveBeenLastCalledWith([
      'public',
      'admin',
      'branch:branch-q7',
    ]);
    expect(emitMock).toHaveBeenLastCalledWith('inventory:updated', {
      branchId: 'branch-q7',
      productId: 'prod-1',
      action: 'received',
    });

    service.emitOrderCreated({
      orderId: 'order-1',
      orderCode: 'CB-20261202-1234',
      branchId: 'branch-q7',
      userId: 'cust-1',
    });
    expect(toMock).toHaveBeenLastCalledWith([
      'admin',
      'branch:branch-q7',
      'user:cust-1',
    ]);
    expect(emitMock).toHaveBeenLastCalledWith(
      'order:created',
      expect.objectContaining({ orderId: 'order-1' }),
    );

    service.emitB2bUpdated({
      rfqId: 'rfq-1',
      rfqCode: 'RFQ-20261202-1001',
      status: 'QUOTED',
      userId: 'b2b-1',
    });
    expect(toMock).toHaveBeenLastCalledWith([
      'admin',
      'public',
      'user:b2b-1',
    ]);
    expect(emitMock).toHaveBeenLastCalledWith(
      'b2b:updated',
      expect.objectContaining({ rfqCode: 'RFQ-20261202-1001', status: 'QUOTED' }),
    );
  });

  it('RealtimeGateway.handleConnection should join public for guests and role-based rooms for valid JWT', async () => {
    const jwtMock = {
      verifyAsync: vi.fn(),
    };
    const gateway = new RealtimeGateway(service, jwtMock as any);
    gateway.afterInit(serverMock as any);

    // 1. Guest (no token)
    const guestClient = {
      id: 'sock-guest',
      handshake: { auth: {}, headers: {} },
      data: {},
      rooms: new Set<string>(['sock-guest']),
      join: vi.fn(async (room: string) => {
        guestClient.rooms.add(room);
      }),
      leave: vi.fn(),
    };
    await gateway.handleConnection(guestClient as any);
    expect(guestClient.join).toHaveBeenCalledTimes(1);
    expect(guestClient.join).toHaveBeenCalledWith('public');

    // 2. ADMIN via handshake.auth.token
    jwtMock.verifyAsync.mockResolvedValueOnce({
      sub: 'admin-1',
      role: Role.ADMIN,
      branchId: null,
    });
    const adminClient = {
      id: 'sock-admin',
      handshake: { auth: { token: 'Bearer admin-jwt' }, headers: {} },
      data: {},
      rooms: new Set<string>(['sock-admin']),
      join: vi.fn(async (room: string) => {
        adminClient.rooms.add(room);
      }),
      leave: vi.fn(),
    };
    await gateway.handleConnection(adminClient as any);
    expect(adminClient.rooms.has('public')).toBe(true);
    expect(adminClient.rooms.has('user:admin-1')).toBe(true);
    expect(adminClient.rooms.has('admin')).toBe(true);

    // 3. BRANCH_MANAGER via Authorization header
    jwtMock.verifyAsync.mockResolvedValueOnce({
      sub: 'mgr-1',
      role: Role.BRANCH_MANAGER,
      branchId: 'branch-q7',
    });
    const mgrClient = {
      id: 'sock-mgr',
      handshake: {
        auth: {},
        headers: { authorization: 'Bearer mgr-jwt' },
      },
      data: {},
      rooms: new Set<string>(['sock-mgr']),
      join: vi.fn(async (room: string) => {
        mgrClient.rooms.add(room);
      }),
      leave: vi.fn(),
    };
    await gateway.handleConnection(mgrClient as any);
    expect(mgrClient.rooms.has('public')).toBe(true);
    expect(mgrClient.rooms.has('user:mgr-1')).toBe(true);
    expect(mgrClient.rooms.has('branch:branch-q7')).toBe(true);

    // 4. Invalid token -> gracefully stays in public without throwing
    jwtMock.verifyAsync.mockRejectedValueOnce(new Error('jwt expired'));
    const expiredClient = {
      id: 'sock-exp',
      handshake: { auth: { token: 'bad-token' }, headers: {} },
      data: {},
      rooms: new Set<string>(['sock-exp']),
      join: vi.fn(async (room: string) => {
        expiredClient.rooms.add(room);
      }),
      leave: vi.fn(),
    };
    await expect(
      gateway.handleConnection(expiredClient as any),
    ).resolves.toBeUndefined();
    expect(expiredClient.rooms.has('public')).toBe(true);
    expect(expiredClient.rooms.size).toBe(2);
  });

  it('RealtimeGateway.handleBranchSubscribe should leave old branch room and join new branch room', async () => {
    const gateway = new RealtimeGateway(service, { verifyAsync: vi.fn() } as any);
    const rooms = new Set<string>(['sock-1', 'public', 'branch:branch-old']);
    const client = {
      id: 'sock-1',
      data: {},
      rooms,
      join: vi.fn(async (room: string) => {
        rooms.add(room);
      }),
      leave: vi.fn(async (room: string) => {
        rooms.delete(room);
      }),
    };

    const res = await gateway.handleBranchSubscribe(client as any, {
      branchId: 'branch-q7',
    });

    expect(res).toEqual({ ok: true, room: 'branch:branch-q7' });
    expect(client.leave).toHaveBeenCalledWith('branch:branch-old');
    expect(client.join).toHaveBeenCalledWith('branch:branch-q7');

    const badRes = await gateway.handleBranchSubscribe(client as any, {
      branchId: '  ',
    });
    expect(badRes.ok).toBe(false);
  });
});
