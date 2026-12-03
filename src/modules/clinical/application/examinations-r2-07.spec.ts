import { ForbiddenException } from '@nestjs/common';
import { Role } from '@/shared/common/enums/role.enum';
import { ExaminationsService } from './examinations.service';
import { MedicalRecordsService } from './medical-records.service';

describe('R2-07 / P32: ExaminationsService lab results relation & clean user errors', () => {
  it('nạp medicalRecord.labTestOrders.results trong findOne và findByAppointment', async () => {
    const examinationsRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'exam-1',
        medicalRecord: { labTestOrders: [{ id: 'lab-1', results: [{ parameter: 'WBC' }] }] },
      }),
    };
    const service = new ExaminationsService(
      examinationsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.findOne('exam-1');
    await service.findByAppointment('appt-1');

    for (const call of examinationsRepository.findOne.mock.calls) {
      const [opts] = call as [{ relations: string[] }];
      expect(opts.relations).toContain('medicalRecord.labTestOrders');
      expect(opts.relations).toContain('medicalRecord.labTestOrders.results');
    }
  });

  it('không để lộ mã nội bộ BR-07 hay FR-08 trong lỗi của MedicalRecordsService', async () => {
    const doctorsRepository = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    const em = {
      query: jest.fn().mockResolvedValue(undefined),
      findOne: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'appt-1', status: 'CHECKED_IN', doctorId: null }),
    };
    const dataSource = {
      transaction: jest.fn((work: (manager: typeof em) => Promise<unknown>) => work(em)),
    };
    const service = new MedicalRecordsService(
      {} as never,
      {} as never,
      {} as never,
      doctorsRepository as never,
      {} as never,
      dataSource as never,
      {} as never,
      {} as never,
    );

    let caught: unknown;
    try {
      await service.openForAppointment({ appointmentId: 'appt-1' }, {
        userId: 'staff-1',
        role: Role.RECEPTIONIST,
      } as never);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as ForbiddenException).message).not.toContain('BR-07');
    expect((caught as ForbiddenException).message).not.toContain('FR-08');
  });
});
