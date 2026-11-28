import { StaffNotificationsService } from './staff-notifications.service';
import {
  STAFF_NOTIFICATION_RECIPIENTS,
  StaffNotificationType,
} from '@/shared/common/enums/staff-notification.enum';
import { Role } from '@/shared/common/enums/role.enum';

describe('StaffNotificationsService EMERGENCY_RED & doctors.branch_id fallback (BUG-14 BE)', () => {
  it('maps EMERGENCY_RED recipients to ADMIN, MANAGER, RECEPTIONIST, and DOCTOR', () => {
    expect(STAFF_NOTIFICATION_RECIPIENTS[StaffNotificationType.EMERGENCY_RED]).toEqual([
      Role.ADMIN,
      Role.MANAGER,
      Role.RECEPTIONIST,
      Role.DOCTOR,
    ]);
  });

  it('includes doctors.branch_id EXISTS fallback in resolveRecipients and inserts idempotent notifications', async () => {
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
      'user.branch_id = :branchId OR user.branch_id IS NULL OR EXISTS (SELECT 1 FROM doctors d WHERE d.user_id = user.id AND d.branch_id = :branchId AND d.active = true AND d.deleted_at IS NULL)',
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
});
