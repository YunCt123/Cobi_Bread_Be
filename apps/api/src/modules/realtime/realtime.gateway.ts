import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Role } from '@prisma/client';
import { Server, Socket } from 'socket.io';
import { getCorsOptions } from '../../common/config/cors.config.js';
import { RealtimeService } from './realtime.service.js';

interface SocketJwtPayload {
  sub?: string;
  userId?: string;
  role?: Role;
  branchId?: string | null;
}

@WebSocketGateway({
  namespace: '/realtime',
  cors: getCorsOptions(),
})
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly realtimeService: RealtimeService,
    private readonly jwtService: JwtService,
  ) {}

  afterInit(server: Server): void {
    this.realtimeService.setServer(server);
    this.logger.log('WebSocket Gateway /realtime initialized');
  }

  private extractToken(client: Socket): string | null {
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string' && authToken.trim() !== '') {
      return authToken.trim().replace(/^Bearer\s+/i, '');
    }

    const authHeader = client.handshake.headers?.authorization;
    if (typeof authHeader === 'string' && authHeader.trim() !== '') {
      return authHeader.trim().replace(/^Bearer\s+/i, '');
    }

    return null;
  }

  async handleConnection(client: Socket): Promise<void> {
    try {
      await client.join('public');

      const token = this.extractToken(client);
      if (!token) {
        return;
      }

      try {
        const payload =
          await this.jwtService.verifyAsync<SocketJwtPayload>(token);
        const userId = payload.sub ?? payload.userId;

        if (userId) {
          await client.join(`user:${userId}`);
        }
        if (payload.role === Role.ADMIN) {
          await client.join('admin');
        }
        if (
          (payload.role === Role.BRANCH_MANAGER ||
            payload.role === Role.STAFF) &&
          payload.branchId
        ) {
          await client.join(`branch:${payload.branchId}`);
        }

        client.data.user = {
          userId: userId ?? null,
          role: payload.role ?? null,
          branchId: payload.branchId ?? null,
        };
      } catch {
        // Khách vãng lai hoặc token hết hạn/không hợp lệ -> giữ ở room public, không throw lỗi
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`handleConnection warning for ${client.id}: ${message}`);
    }
  }

  handleDisconnect(_client: Socket): void {
    // Socket.IO tự động dọn rooms khi client ngắt kết nối
  }

  @SubscribeMessage('branch:subscribe')
  async handleBranchSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { branchId?: string } | undefined,
  ): Promise<{ ok: boolean; room?: string; error?: string }> {
    const branchId =
      typeof body?.branchId === 'string' ? body.branchId.trim() : '';

    if (!branchId) {
      return { ok: false, error: 'branchId is required' };
    }

    const targetRoom = `branch:${branchId}`;
    const userRole = client.data?.user?.role;
    const userBranchId = client.data?.user?.branchId;
    const isBranchBoundRole =
      userRole === Role.BRANCH_MANAGER || userRole === Role.STAFF;

    if (isBranchBoundRole && userBranchId && branchId !== userBranchId) {
      return { ok: false, error: 'Forbidden: cannot subscribe to another branch' };
    }

    const managerBranchRoom =
      isBranchBoundRole && userBranchId ? `branch:${userBranchId}` : null;

    for (const room of client.rooms) {
      if (
        room.startsWith('branch:') &&
        room !== targetRoom &&
        room !== managerBranchRoom
      ) {
        await client.leave(room);
      }
    }

    await client.join(targetRoom);
    return { ok: true, room: targetRoom };
  }

  @SubscribeMessage('order:subscribe')
  async handleOrderSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { orderId?: string } | undefined,
  ): Promise<{ ok: boolean; room?: string; error?: string }> {
    const orderId =
      typeof body?.orderId === 'string' ? body.orderId.trim() : '';

    if (!orderId) {
      return { ok: false, error: 'orderId is required' };
    }

    const targetRoom = `order:${orderId}`;
    await client.join(targetRoom);
    return { ok: true, room: targetRoom };
  }
}
