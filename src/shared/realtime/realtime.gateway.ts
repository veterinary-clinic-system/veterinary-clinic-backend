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
import { Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BRANCH_ROOM_PREFIX = 'branch:';
const ALL_BRANCHES_ROOM = 'branch:all';

@WebSocketGateway({
  cors: {
    origin: '*',
    credentials: true,
  },
  namespace: '/realtime',
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  afterInit() {
    this.logger.log('Realtime WebSocket Gateway initialized on namespace /realtime');
  }

  handleConnection(client: Socket) {
    this.logger.debug(`Socket client connected: ${client.id}`);
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`Socket client disconnected: ${client.id}`);
  }

  @SubscribeMessage('branch:join')
  async handleBranchJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload?: { branchId?: string | null },
  ): Promise<{ room: string | null }> {
    await this.leaveBranchRooms(client);

    const rawBranchId = payload?.branchId;
    if (rawBranchId === undefined || rawBranchId === null || rawBranchId === '') {
      await client.join(ALL_BRANCHES_ROOM);
      return { room: ALL_BRANCHES_ROOM };
    }

    if (typeof rawBranchId === 'string' && UUID_REGEX.test(rawBranchId.trim())) {
      const room = `${BRANCH_ROOM_PREFIX}${rawBranchId.trim()}`;
      await client.join(room);
      return { room };
    }

    this.logger.warn(`Invalid branchId in branch:join from ${client.id}: ${String(rawBranchId)}`);
    return { room: null };
  }

  @SubscribeMessage('branch:leave')
  async handleBranchLeave(@ConnectedSocket() client: Socket): Promise<{ ok: true }> {
    await this.leaveBranchRooms(client);
    return { ok: true };
  }

  private async leaveBranchRooms(client: Socket): Promise<void> {
    const rooms = Array.from(client.rooms ?? []);
    for (const room of rooms) {
      if (room.startsWith(BRANCH_ROOM_PREFIX)) {
        await client.leave(room);
      }
    }
  }

  /**
   * Phát sự kiện lịch hẹn thay đổi (đặt mới, hủy, đổi trạng thái)
   */
  emitAppointmentChanged(data?: {
    appointmentId?: string;
    branchId?: string;
    doctorId?: string;
    date?: string;
  }) {
    try {
      this.server?.emit('appointment:changed', data ?? {});
    } catch (error) {
      this.logger.error('Failed to emit appointment:changed', error);
    }
  }

  /**
   * Phát sự kiện hàng chờ thay đổi (check-in, walk-in, gọi khám, hoàn tất)
   */
  emitQueueChanged(data?: {
    branchId?: string;
    queueDate?: string;
    ticketNumber?: number;
    status?: string;
  }) {
    try {
      this.server?.emit('queue:changed', data ?? {});
    } catch (error) {
      this.logger.error('Failed to emit queue:changed', error);
    }
  }

  /**
   * Phát sự kiện cảnh báo khẩn cấp realtime khi có ca Đỏ (RED) vào hàng chờ
   */
  emitQueueEmergencyRed(data?: {
    branchId?: string;
    doctorId?: string;
    queueEntryId?: string;
    petName?: string;
    ticketNumber?: number;
  }) {
    try {
      const payload = data ?? {};
      if (payload.branchId) {
        this.server
          ?.to([`${BRANCH_ROOM_PREFIX}${payload.branchId}`, ALL_BRANCHES_ROOM])
          .emit('queue:emergency_red', payload);
        return;
      }
      this.server?.emit('queue:emergency_red', payload);
    } catch (error) {
      this.logger.error('Failed to emit queue:emergency_red', error);
    }
  }
}
