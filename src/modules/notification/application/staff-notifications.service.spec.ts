import { Logger } from '@nestjs/common';
import { StaffNotificationsService } from './staff-notifications.service';
import {
  STAFF_NOTIFICATION_RECIPIENTS,
  StaffNotificationType,
} from '@/shared/common/enums/staff-notification.enum';
import { Role } from '@/shared/common/enums/role.enum';

describe('StaffNotificationsService EMERGENCY_RED & doctors.branch_id fallback (BUG-14 BE & BE-PREEXISTING-01)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('maps EMERGENCY_RED recipients to ADMIN, MANAGER, RECEPTIONIST, and DOCTOR', () => {
    expect(STAFF_NOTIFICATION_RECIPIENTS[StaffNotificationType.EMERGENCY_RED]).toEqual([
      Role.ADMIN,
      Role.MANAGER,
      Role.RECEPTIONIST,
      Role.DOCTOR,
    ]);
  });

  it('casts both user.branch_id and doctors.branch_id to text in resolveRecipients and inserts idempotent notifications', async () => {
    const selectQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }, { id: 'doctor-user-1' }]),
    };
    const insertQb = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ identifiers: [{ id: 'n1' }, { id: 'n2' }] }),
    };

    const manager = {
      createQueryBuilder: jest.fn((entity?: unknown) => (entity ? selectQb : insertQb)),
    };

    const service = new StaffNotificationsService({} as never);
    const inserted = await service.notify(manager as never, {
      type: StaffNotificationType.EMERGENCY_RED,
      title: 'Ca cấp cứu ĐỎ #1 — Milo',
      body: 'Milo cần cấp cứu ngay',
      link: '/staff/queue?branchId=branch-1',
      branchId: 'branch-1',
      dedupeKey: 'emergency-red:entry-1',
    });

    expect(inserted).toBe(2);

    const branchWhereCall = selectQb.andWhere.mock.calls.find(([sql]) =>
      String(sql).includes('doctors d'),
    );
    expect(branchWhereCall).toBeDefined();
    expect(branchWhereCall?.[0]).toContain(
      'CAST(user.branch_id AS text) = :branchId OR user.branch_id IS NULL OR EXISTS (SELECT 1 FROM doctors d WHERE d.user_id = user.id AND CAST(d.branch_id AS text) = :branchId AND d.active = true AND d.deleted_at IS NULL)',
    );
    expect(branchWhereCall?.[1]).toEqual({ branchId: 'branch-1' });

    expect(insertQb.values).toHaveBeenCalledWith([
      expect.objectContaining({
        recipientUserId: 'admin-1',
        type: StaffNotificationType.EMERGENCY_RED,
        branchId: 'branch-1',
        dedupeKey: 'emergency-red:entry-1:admin-1',
      }),
      expect.objectContaining({
        recipientUserId: 'doctor-user-1',
        type: StaffNotificationType.EMERGENCY_RED,
        branchId: 'branch-1',
        dedupeKey: 'emergency-red:entry-1:doctor-user-1',
      }),
    ]);
    expect(insertQb.orIgnore).toHaveBeenCalledTimes(1);
  });

  it('wraps active-transaction notify in SAVEPOINT and RELEASE SAVEPOINT on success and when no recipients match', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const selectQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValueOnce([{ id: 'admin-1' }])
        .mockResolvedValueOnce([]),
    };
    const insertQb = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ identifiers: [{ id: 'n1' }] }),
    };

    const manager = {
      queryRunner: { isTransactionActive: true },
      query,
      createQueryBuilder: jest.fn((entity?: unknown) => (entity ? selectQb : insertQb)),
    };

    const service = new StaffNotificationsService({} as never);
    const inserted = await service.notify(manager as never, {
      type: StaffNotificationType.PAYMENT_RECEIVED,
      title: 'Đã nhận thanh toán SePay',
      body: 'Hóa đơn HD000001: đã nhận 100.000 đ.',
      branchId: 'branch-1',
      dedupeKey: 'payment-received:pay-1',
    });

    expect(inserted).toBe(1);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'SAVEPOINT staff_notify_sp',
      'RELEASE SAVEPOINT staff_notify_sp',
    ]);

    query.mockClear();

    const emptyInserted = await service.notify(manager as never, {
      type: StaffNotificationType.PAYMENT_RECEIVED,
      title: 'Đã nhận thanh toán SePay',
      body: 'Hóa đơn HD000002: đã nhận 100.000 đ.',
      branchId: 'branch-1',
      dedupeKey: 'payment-received:pay-2',
    });

    expect(emptyInserted).toBe(0);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'SAVEPOINT staff_notify_sp',
      'RELEASE SAVEPOINT staff_notify_sp',
    ]);
  });

  it('rolls back and releases SAVEPOINT on SQL error inside an active transaction and returns 0 without aborting parent transaction', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const query = jest.fn().mockResolvedValue(undefined);
    const selectQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockRejectedValue(new Error('operator does not exist: uuid = text')),
    };

    const manager = {
      queryRunner: { isTransactionActive: true },
      query,
      createQueryBuilder: jest.fn(() => selectQb),
    };

    const service = new StaffNotificationsService({} as never);
    const inserted = await service.notify(manager as never, {
      type: StaffNotificationType.PAYMENT_RECEIVED,
      title: 'Đã nhận thanh toán SePay',
      body: 'Hóa đơn HD000001: đã nhận 100.000 đ.',
      branchId: 'branch-1',
      dedupeKey: 'payment-received:pay-err',
    });

    expect(inserted).toBe(0);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'SAVEPOINT staff_notify_sp',
      'ROLLBACK TO SAVEPOINT staff_notify_sp',
      'RELEASE SAVEPOINT staff_notify_sp',
    ]);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('operator does not exist: uuid = text'),
    );
  });

  it('skips SAVEPOINT when no transaction is active on the EntityManager', async () => {
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const query = jest.fn().mockResolvedValue(undefined);
    const selectQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockRejectedValue(new Error('db unavailable')),
    };

    const manager = {
      queryRunner: { isTransactionActive: false },
      query,
      createQueryBuilder: jest.fn(() => selectQb),
    };

    const service = new StaffNotificationsService({} as never);
    const inserted = await service.notify(manager as never, {
      type: StaffNotificationType.PAYMENT_RECEIVED,
      title: 'Đã nhận thanh toán SePay',
      body: 'Hóa đơn HD000001: đã nhận 100.000 đ.',
      branchId: null,
      dedupeKey: 'payment-received:pay-no-tx',
    });

    expect(inserted).toBe(0);
    expect(query).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('db unavailable'));
  });
});
