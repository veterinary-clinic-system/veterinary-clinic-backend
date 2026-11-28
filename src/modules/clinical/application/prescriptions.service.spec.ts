import { ConflictException } from '@nestjs/common';
import { MedicalRecord } from '@/modules/clinical/domain/entities/medical-record.entity';
import { Prescription } from '@/modules/clinical/domain/entities/prescription.entity';
import { Appointment } from '@/modules/scheduling/domain/entities/appointment.entity';
import {
  InventoryReferenceType,
  InventoryTransactionType,
} from '@/shared/common/enums/inventory-transaction-type.enum';
import { MedicalRecordStatus } from '@/shared/common/enums/medical-record-status.enum';
import { PrescriptionStatus } from '@/shared/common/enums/prescription-status.enum';
import { COMPLETED_MEDICAL_RECORD_MESSAGE } from './medical-record-guard.util';
import { PrescriptionsService } from './prescriptions.service';

describe('PrescriptionsService.dispense', () => {
  const BRANCH_ID = 'branch-1';
  const PRESCRIPTION_ID = 'presc-1';

  interface Line {
    id: string;
    medicationItemId: string;
    medicationName: string;
    quantity: number;
    durationDays: number;
  }

  function buildPrescription(lines: Line[], status = PrescriptionStatus.DISPENSING) {
    return {
      id: PRESCRIPTION_ID,
      medicalRecordId: 'record-1',
      status,
      items: lines.map((line) => ({
        id: line.id,
        medicationId: `med-${line.id}`,
        quantity: line.quantity,
        durationDays: line.durationDays,
        medication: {
          itemId: line.medicationItemId,
          item: { itemName: line.medicationName },
        },
      })),
    } as unknown as Prescription;
  }

  function makeService(options: {
    lines: Line[];

    available: Record<string, number>;
    status?: PrescriptionStatus;
  }) {
    const prescription = buildPrescription(options.lines, options.status);

    const issue = jest.fn().mockResolvedValue([]);
    const getAvailable = jest
      .fn()
      .mockImplementation(async (itemId: string) => options.available[itemId] ?? 0);

    const manager = {
      query: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockImplementation(async (entity: unknown) => {
        if (entity === Prescription) return prescription;
        if (entity === MedicalRecord) return { id: 'record-1', appointmentId: 'appt-1' };
        if (entity === Appointment) return { id: 'appt-1', branchId: BRANCH_ID };
        return null;
      }),
    };

    const dataSource = {
      manager,
      transaction: (work: (em: typeof manager) => Promise<unknown>) => work(manager),
    };

    const prescriptionsRepository = {
      findOne: jest.fn().mockResolvedValue(prescription),
      update: jest.fn().mockResolvedValue(undefined),
    };

    const service = new PrescriptionsService(
      prescriptionsRepository as never,
      { issue, getAvailable } as never,
      dataSource as never,
    );

    return { service, issue, getAvailable, manager };
  }

  const TWO_LINES: Line[] = [
    {
      id: 'l1',
      medicationItemId: 'item-a',
      medicationName: 'Amoxicillin',
      quantity: 10,
      durationDays: 5,
    },
    {
      id: 'l2',
      medicationItemId: 'item-b',
      medicationName: 'Meloxicam',
      quantity: 4,
      durationDays: 2,
    },
  ];

  it('mot dong thieu ton -> ca don 409 va KHONG dong nao bi tru', async () => {
    const { service, issue } = makeService({
      lines: TWO_LINES,

      available: { 'item-a': 100, 'item-b': 1 },
    });

    await expect(service.dispense(PRESCRIPTION_ID, 'user-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(issue).not.toHaveBeenCalled();
  });

  it('thong bao thieu ton liet ke DU moi dong thieu, khong dung o dong dau tien', async () => {
    const { service } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 0, 'item-b': 0 },
    });

    await expect(service.dispense(PRESCRIPTION_ID, 'user-1')).rejects.toThrow(
      /Amoxicillin.*Meloxicam/s,
    );
  });

  it('don da DISPENSED -> 409, kho khong bi tru lan hai', async () => {
    const { service, issue } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
      status: PrescriptionStatus.DISPENSED,
    });

    await expect(service.dispense(PRESCRIPTION_ID, 'user-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(issue).not.toHaveBeenCalled();
  });

  it('don da CANCELLED khong cap phat duoc', async () => {
    const { service, issue } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
      status: PrescriptionStatus.CANCELLED,
    });

    await expect(service.dispense(PRESCRIPTION_ID, 'user-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(issue).not.toHaveBeenCalled();
  });

  it('du ton -> tru dung mot lan moi dong, theo `quantity` chu khong phai `durationDays`', async () => {
    const { service, issue } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
    });

    await service.dispense(PRESCRIPTION_ID, 'user-1');

    expect(issue).toHaveBeenCalledTimes(2);
    expect(issue.mock.calls.map(([params]) => [params.itemId, params.quantity])).toEqual([
      ['item-a', 10],
      ['item-b', 4],
    ]);
  });

  it('moi lan tru kho deu duoc gan nhan DISPENSE va tro ve don thuoc', async () => {
    const { service, issue } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
    });

    await service.dispense(PRESCRIPTION_ID, 'user-1');

    for (const [params] of issue.mock.calls) {
      expect(params.type).toBe(InventoryTransactionType.DISPENSE);
      expect(params.referenceType).toBe(InventoryReferenceType.PRESCRIPTION);
      expect(params.referenceId).toBe(PRESCRIPTION_ID);
      expect(params.performedByUserId).toBe('user-1');
      expect(params.branchId).toBe(BRANCH_ID);
    }
  });

  it('tru kho chay trong CUNG transaction cua don - khong tu mo transaction rieng', async () => {
    const { service, issue, manager } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
    });

    await service.dispense(PRESCRIPTION_ID, 'user-1');

    for (const call of issue.mock.calls) {
      expect(call[1]).toBe(manager);
    }
  });

  it('khoa theo don truoc khi doc trang thai - chan hai duoc si bam cung luc', async () => {
    const { service, manager } = makeService({
      lines: TWO_LINES,
      available: { 'item-a': 100, 'item-b': 100 },
    });

    await service.dispense(PRESCRIPTION_ID, 'user-1');

    expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), [
      `prescription:${PRESCRIPTION_ID}`,
    ]);
  });

  describe('BUG-08: khóa sửa/tạo/hủy đơn khi hồ sơ bệnh án đã COMPLETED', () => {
    function makeRecordLockedService(
      recordStatus: MedicalRecordStatus,
      prescriptionStatus = PrescriptionStatus.PRESCRIBED,
    ) {
      const prescription = buildPrescription(TWO_LINES, prescriptionStatus);
      const record = { id: 'record-1', appointmentId: 'appt-1', status: recordStatus };

      const issue = jest.fn().mockResolvedValue([]);
      const getAvailable = jest.fn().mockResolvedValue(100);
      const manager = {
        query: jest.fn().mockResolvedValue(undefined),
        update: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
        create: jest.fn((_entity: unknown, data: unknown) => data),
        save: jest.fn().mockResolvedValue(prescription),
        find: jest.fn().mockResolvedValue([{ id: 'med-1' }]),
        findOne: jest.fn().mockImplementation(async (entity: unknown) => {
          if (entity === Prescription) return prescription;
          if (entity === MedicalRecord) return record;
          if (entity === Appointment) return { id: 'appt-1', branchId: BRANCH_ID };
          return null;
        }),
      };

      const dataSource = {
        manager,
        transaction: (work: (em: typeof manager) => Promise<unknown>) => work(manager),
      };

      const prescriptionsRepository = {
        findOne: jest.fn().mockResolvedValue(prescription),
        update: jest.fn().mockResolvedValue(undefined),
      };

      const service = new PrescriptionsService(
        prescriptionsRepository as never,
        { issue, getAvailable } as never,
        dataSource as never,
      );

      return { service, manager, issue, prescriptionsRepository };
    }

    it('create trên hồ sơ COMPLETED -> 409 và có khóa pg_advisory_xact_lock theo medicalRecordId', async () => {
      const { service, manager } = makeRecordLockedService(MedicalRecordStatus.COMPLETED);

      await expect(
        service.create('record-1', {
          items: [{ medicationId: 'med-1', dosage: '1 viên', quantity: 2, durationDays: 2 }],
        }),
      ).rejects.toThrow(new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE));

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('update trên hồ sơ COMPLETED -> 409 và có khóa pg_advisory_xact_lock theo medicalRecordId', async () => {
      const { service, manager } = makeRecordLockedService(MedicalRecordStatus.COMPLETED);

      await expect(service.update(PRESCRIPTION_ID, { notes: 'sửa ghi chú' })).rejects.toThrow(
        new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE),
      );

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('cancel trên hồ sơ COMPLETED -> 409 và có khóa pg_advisory_xact_lock theo medicalRecordId', async () => {
      const { service, manager } = makeRecordLockedService(MedicalRecordStatus.COMPLETED);

      await expect(service.cancel(PRESCRIPTION_ID)).rejects.toThrow(
        new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE),
      );

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('startDispensing và dispense VẪN hoạt động cho dược sĩ khi hồ sơ đã COMPLETED', async () => {
      const { service: startSvc, prescriptionsRepository } = makeRecordLockedService(
        MedicalRecordStatus.COMPLETED,
        PrescriptionStatus.PRESCRIBED,
      );
      await startSvc.startDispensing(PRESCRIPTION_ID);
      expect(prescriptionsRepository.update).toHaveBeenCalledWith(
        { id: PRESCRIPTION_ID },
        { status: PrescriptionStatus.DISPENSING },
      );

      const { service: dispenseSvc, issue } = makeRecordLockedService(
        MedicalRecordStatus.COMPLETED,
        PrescriptionStatus.DISPENSING,
      );
      await dispenseSvc.dispense(PRESCRIPTION_ID, 'pharmacist-1');
      expect(issue).toHaveBeenCalledTimes(2);
    });
  });
});
