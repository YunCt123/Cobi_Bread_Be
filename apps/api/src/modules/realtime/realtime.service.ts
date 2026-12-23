import { Injectable, Logger } from '@nestjs/common';
import type { Server } from 'socket.io';

export type CrudAction = 'created' | 'updated' | 'deleted';

@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private server: Server | null = null;

  setServer(server: Server): void {
    this.server = server;
  }

  emitToRooms(
    rooms: string | string[],
    event: string,
    payload: Record<string, unknown>,
  ): void {
    if (!this.server) {
      return;
    }

    const roomList = Array.isArray(rooms) ? rooms : [rooms];
    const uniqueRooms = Array.from(
      new Set(roomList.map((room) => room.trim()).filter(Boolean)),
    );

    if (uniqueRooms.length === 0) {
      return;
    }

    try {
      this.server.to(uniqueRooms).emit(event, payload);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Không thể emit WebSocket event '${event}' tới [${uniqueRooms.join(', ')}]: ${message}`,
      );
    }
  }

  emitInventoryUpdated(payload: {
    branchId: string;
    productId?: string;
    productIds?: string[];
    action: string;
  }): void {
    this.emitToRooms(
      ['public', 'admin', `branch:${payload.branchId}`],
      'inventory:updated',
      payload,
    );
  }

  emitOrderCreated(payload: {
    orderId: string;
    orderCode: string;
    branchId: string | null;
    userId: string | null;
  }): void {
    const rooms = ['admin'];
    if (payload.branchId) {
      rooms.push(`branch:${payload.branchId}`);
    }
    if (payload.userId) {
      rooms.push(`user:${payload.userId}`);
    }
    this.emitToRooms(rooms, 'order:created', payload);
  }

  emitOrderUpdated(payload: {
    orderId: string;
    orderCode?: string;
    status?: string;
    paymentStatus?: string;
    branchId: string | null;
    userId: string | null;
    action?: string;
  }): void {
    const rooms = ['admin', `order:${payload.orderId}`];
    if (payload.branchId) {
      rooms.push(`branch:${payload.branchId}`);
    }
    if (payload.userId) {
      rooms.push(`user:${payload.userId}`);
    }
    this.emitToRooms(rooms, 'order:updated', payload);
  }

  emitPaymentStatus(payload: {
    orderId: string;
    status: 'PAID' | 'UNPAID' | 'EXPIRED' | 'CANCELLED';
    paymentMethod: string;
    branchId?: string | null;
    userId?: string | null;
  }): void {
    const rooms = ['admin', `order:${payload.orderId}`];
    if (payload.branchId) {
      rooms.push(`branch:${payload.branchId}`);
    }
    if (payload.userId) {
      rooms.push(`user:${payload.userId}`);
    }
    this.emitToRooms(rooms, 'payment:status', {
      orderId: payload.orderId,
      status: payload.status,
      paymentMethod: payload.paymentMethod,
    });
  }

  emitProductUpdated(payload: { productId: string; action: CrudAction }): void {
    this.emitToRooms(['public', 'admin'], 'product:updated', payload);
  }

  emitCategoryUpdated(payload: {
    categoryId: string;
    action: CrudAction;
  }): void {
    this.emitToRooms(['public', 'admin'], 'category:updated', payload);
  }

  emitBranchUpdated(payload: { branchId: string; action: CrudAction }): void {
    this.emitToRooms(['public', 'admin'], 'branch:updated', payload);
  }

  emitB2bCreated(payload: {
    rfqId: string;
    rfqCode: string;
    userId: string | null;
  }): void {
    const rooms = ['admin'];
    if (payload.userId) {
      rooms.push(`user:${payload.userId}`);
    }
    this.emitToRooms(rooms, 'b2b:created', payload);
  }

  emitB2bUpdated(payload: {
    rfqId: string;
    rfqCode: string;
    status: string;
    userId: string | null;
  }): void {
    const rooms = ['admin', 'public'];
    if (payload.userId) {
      rooms.push(`user:${payload.userId}`);
    }
    this.emitToRooms(rooms, 'b2b:updated', payload);
  }
}
