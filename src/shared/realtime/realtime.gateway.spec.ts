import { RealtimeGateway } from './realtime.gateway';

describe('RealtimeGateway branch room isolation (BUG-14 BE)', () => {
  const BRANCH_A = '11111111-1111-4111-8111-111111111111';
  const BRANCH_B = '22222222-2222-4222-8222-222222222222';

  function createGateway() {
    const gateway = new RealtimeGateway();
    const roomEmit = jest.fn();
    const server = {
      to: jest.fn().mockReturnValue({ emit: roomEmit }),
      emit: jest.fn(),
    };
    gateway.server = server as never;
    return { gateway, server, roomEmit };
  }

  function createSocket(initialRooms: string[] = ['socket-1']) {
    const rooms = new Set<string>(initialRooms);
    const socket = {
      id: 'socket-1',
      rooms,
      join: jest.fn(async (room: string) => {
        rooms.add(room);
      }),
      leave: jest.fn(async (room: string) => {
        rooms.delete(room);
      }),
    };
    return socket;
  }

  it('joins branch:<uuid> on branch:join and leaves previous branch:* rooms', async () => {
    const { gateway } = createGateway();
    const client = createSocket(['socket-1', `branch:${BRANCH_A}`, 'other:room']);

    const res = await gateway.handleBranchJoin(client as never, { branchId: BRANCH_B });

    expect(res).toEqual({ room: `branch:${BRANCH_B}` });
    expect(client.leave).toHaveBeenCalledWith(`branch:${BRANCH_A}`);
    expect(client.leave).not.toHaveBeenCalledWith('socket-1');
    expect(client.leave).not.toHaveBeenCalledWith('other:room');
    expect(client.join).toHaveBeenCalledWith(`branch:${BRANCH_B}`);
    expect(client.rooms.has(`branch:${BRANCH_B}`)).toBe(true);
    expect(client.rooms.has(`branch:${BRANCH_A}`)).toBe(false);
  });

  it('joins branch:all when branchId is null or undefined', async () => {
    const { gateway } = createGateway();
    const client = createSocket(['socket-1', `branch:${BRANCH_A}`]);

    await expect(gateway.handleBranchJoin(client as never, { branchId: null })).resolves.toEqual({
      room: 'branch:all',
    });
    expect(client.leave).toHaveBeenCalledWith(`branch:${BRANCH_A}`);
    expect(client.join).toHaveBeenCalledWith('branch:all');

    const client2 = createSocket(['socket-2']);
    await expect(gateway.handleBranchJoin(client2 as never, undefined)).resolves.toEqual({
      room: 'branch:all',
    });
    expect(client2.join).toHaveBeenCalledWith('branch:all');
  });

  it('rejects non-UUID branchId without joining any room', async () => {
    const { gateway } = createGateway();
    const client = createSocket(['socket-1', `branch:${BRANCH_A}`]);

    const res = await gateway.handleBranchJoin(client as never, { branchId: 'not-a-uuid' });

    expect(res).toEqual({ room: null });
    expect(client.leave).toHaveBeenCalledWith(`branch:${BRANCH_A}`);
    expect(client.join).not.toHaveBeenCalled();
  });

  it('leaves only branch:* rooms on branch:leave', async () => {
    const { gateway } = createGateway();
    const client = createSocket(['socket-1', `branch:${BRANCH_A}`, 'branch:all']);

    await expect(gateway.handleBranchLeave(client as never)).resolves.toEqual({ ok: true });
    expect(client.leave).toHaveBeenCalledWith(`branch:${BRANCH_A}`);
    expect(client.leave).toHaveBeenCalledWith('branch:all');
    expect(client.rooms.has('socket-1')).toBe(true);
  });

  it('emits queue:emergency_red ONLY to branch:<branchId> and branch:all when branchId is set', () => {
    const { gateway, server, roomEmit } = createGateway();
    const payload = {
      branchId: BRANCH_A,
      doctorId: 'doc-1',
      queueEntryId: 'entry-1',
      petName: 'Milo',
      ticketNumber: 3,
    };

    gateway.emitQueueEmergencyRed(payload);

    expect(server.to).toHaveBeenCalledWith([`branch:${BRANCH_A}`, 'branch:all']);
    expect(roomEmit).toHaveBeenCalledWith('queue:emergency_red', payload);
    expect(server.emit).not.toHaveBeenCalled();
  });

  it('falls back to global emit when branchId is missing', () => {
    const { gateway, server } = createGateway();
    const payload = { queueEntryId: 'entry-1', petName: 'Milo', ticketNumber: 3 };

    gateway.emitQueueEmergencyRed(payload);

    expect(server.to).not.toHaveBeenCalled();
    expect(server.emit).toHaveBeenCalledWith('queue:emergency_red', payload);
  });
});
