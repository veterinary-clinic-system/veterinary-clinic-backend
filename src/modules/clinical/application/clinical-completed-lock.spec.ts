import { ConflictException } from '@nestjs/common';
import { Vaccine } from '@/modules/catalog/domain/entities/vaccine.entity';
import { Examination } from '@/modules/clinical/domain/entities/examination.entity';
import { LabTestOrder } from '@/modules/clinical/domain/entities/lab-test-order.entity';
import { MedicalRecord } from '@/modules/clinical/domain/entities/medical-record.entity';
import { Vaccination } from '@/modules/clinical/domain/entities/vaccination.entity';
import { Doctor } from '@/modules/identity/domain/entities/doctor.entity';
import { Pet } from '@/modules/pets/domain/entities/pet.entity';
import { LabTestStatus } from '@/shared/common/enums/lab-test-status.enum';
import { MedicalRecordStatus } from '@/shared/common/enums/medical-record-status.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { ExaminationsService } from './examinations.service';
import { LaboratoriesService } from './laboratories.service';
import { COMPLETED_MEDICAL_RECORD_MESSAGE } from './medical-record-guard.util';
import { VaccinationsService } from './vaccinations.service';

const DOCTOR_ACTOR: AuthenticatedUser = {
  userId: 'user-doc-1',
  phone: '0900000001',
  role: Role.DOCTOR,
  branchId: 'branch-1',
};

const LAB_ACTOR: AuthenticatedUser = {
  userId: 'user-lab-1',
  phone: '0900000002',
  role: Role.STAFF,
  branchId: 'branch-1',
};

describe('BUG-08: khóa sửa sau khi MedicalRecord.status === COMPLETED', () => {
  describe('ExaminationsService', () => {
    function makeExaminationsService(recordStatus: MedicalRecordStatus) {
      const examination = { id: 'exam-1', medicalRecordId: 'record-1', appointmentId: 'appt-1' };
      const labOrder = { id: 'lab-1', medicalRecordId: 'record-1', status: LabTestStatus.ORDERED };
      const record = { id: 'record-1', status: recordStatus };

      const manager = {
        query: jest.fn().mockResolvedValue(undefined),
        findOne: jest.fn().mockImplementation(async (entity: unknown) => {
          if (entity === Examination) return examination;
          if (entity === LabTestOrder) return labOrder;
          if (entity === MedicalRecord) return record;
          return null;
        }),
        create: jest.fn((_entity: unknown, data: unknown) => data),
        save: jest.fn().mockResolvedValue(labOrder),
        update: jest.fn().mockResolvedValue(undefined),
        findOneOrFail: jest.fn().mockResolvedValue(labOrder),
      };

      const dataSource = {
        transaction: jest.fn((work: (em: typeof manager) => Promise<unknown>) => work(manager)),
      };

      const service = new ExaminationsService(
        { findOne: jest.fn().mockResolvedValue(null) } as never,
        {} as never,
        { findOne: jest.fn().mockResolvedValue({ id: 'doctor-1' }) } as never,
        {} as never,
        { openForAppointment: jest.fn().mockResolvedValue(record) } as never,
        {} as never,
        dataSource as never,
      );

      return { service, manager };
    }

    it('chặn create phiếu khám trên hồ sơ COMPLETED và khóa pg_advisory_xact_lock', async () => {
      const { service, manager } = makeExaminationsService(MedicalRecordStatus.COMPLETED);

      await expect(
        service.create({ appointmentId: 'appt-1', diagnosisText: 'Viêm da' }, DOCTOR_ACTOR),
      ).rejects.toThrow(new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE));

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('chặn update phiếu khám trên hồ sơ COMPLETED và khóa pg_advisory_xact_lock', async () => {
      const { service, manager } = makeExaminationsService(MedicalRecordStatus.COMPLETED);

      await expect(service.update('exam-1', { notes: 'Sửa ghi chú' })).rejects.toThrow(
        new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE),
      );

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('chặn createLabTest trên hồ sơ COMPLETED và khóa pg_advisory_xact_lock', async () => {
      const { service, manager } = makeExaminationsService(MedicalRecordStatus.COMPLETED);

      await expect(service.createLabTest('exam-1', { testName: 'Công thức máu' })).rejects.toThrow(
        new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE),
      );

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('chặn updateLabTest trên hồ sơ COMPLETED và khóa pg_advisory_xact_lock', async () => {
      const { service, manager } = makeExaminationsService(MedicalRecordStatus.COMPLETED);

      await expect(service.updateLabTest('lab-1', { resultText: 'Sửa chỉ định' })).rejects.toThrow(
        new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE),
      );

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.update).not.toHaveBeenCalled();
    });
  });

  describe('VaccinationsService', () => {
    function makeVaccinationsService(recordStatus: MedicalRecordStatus) {
      const savedVaccination = {
        id: 'vac-rec-1',
        petId: 'pet-1',
        vaccineId: 'vaccine-1',
        nextDueDate: null,
      };
      const manager = {
        query: jest.fn().mockResolvedValue(undefined),
        findOne: jest.fn().mockImplementation(async (entity: unknown) => {
          if (entity === Pet) return { id: 'pet-1' };
          if (entity === Vaccine) {
            return {
              id: 'vaccine-1',
              itemId: 'item-vac-1',
              active: true,
              doseCount: 1,
              intervalDays: null,
              boosterIntervalDays: null,
              item: { itemName: 'Vắc-xin Dại' },
            };
          }
          if (entity === MedicalRecord) {
            return {
              id: 'record-1',
              petId: 'pet-1',
              appointmentId: 'appt-1',
              status: recordStatus,
            };
          }
          if (entity === Doctor) return { id: 'doctor-1', userId: DOCTOR_ACTOR.userId };
          return null;
        }),
        create: jest.fn((_entity: unknown, data: unknown) => data),
        save: jest.fn().mockResolvedValue(savedVaccination),
        update: jest.fn().mockResolvedValue(undefined),
      };

      const dataSource = {
        transaction: jest.fn((work: (em: typeof manager) => Promise<unknown>) => work(manager)),
      };

      const vaccinationsRepository = {
        findOne: jest.fn().mockResolvedValue(savedVaccination),
      };

      const inventoryService = {
        getAvailable: jest.fn().mockResolvedValue(5),
        issue: jest.fn().mockResolvedValue([{ batchId: 'batch-1', batchNo: 'LOT-01' }]),
      };

      const service = new VaccinationsService(
        vaccinationsRepository as never,
        inventoryService as never,
        dataSource as never,
      );

      return { service, manager, inventoryService };
    }

    it('chặn ghi nhận mũi tiêm gắn vào hồ sơ COMPLETED và khóa pg_advisory_xact_lock', async () => {
      const { service, manager } = makeVaccinationsService(MedicalRecordStatus.COMPLETED);

      await expect(
        service.create(
          {
            petId: 'pet-1',
            vaccineId: 'vaccine-1',
            medicalRecordId: 'record-1',
            doseNumber: 1,
            vaccinatedAt: '2026-10-15',
          },
          DOCTOR_ACTOR,
        ),
      ).rejects.toThrow(new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE));

      expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'record-1',
      ]);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('vẫn cho phép ghi nhận tiêm phòng lẻ (không gắn medicalRecordId)', async () => {
      const { service, manager } = makeVaccinationsService(MedicalRecordStatus.COMPLETED);

      const view = await service.create(
        {
          petId: 'pet-1',
          vaccineId: 'vaccine-1',
          branchId: 'branch-1',
          doseNumber: 1,
          vaccinatedAt: '2026-10-15',
        },
        DOCTOR_ACTOR,
      );

      expect(view.vaccination.id).toBe('vac-rec-1');
      expect(manager.query).not.toHaveBeenCalled();
      expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ medicalRecordId: null }));
      expect(Vaccination).toBeDefined();
    });
  });

  describe('LaboratoriesService.saveResults', () => {
    it('kỹ thuật viên xét nghiệm VẪN lưu được kết quả sau khi MedicalRecord đã COMPLETED', async () => {
      const order = {
        id: 'lab-1',
        medicalRecordId: 'record-1',
        status: LabTestStatus.ORDERED,
        resultDate: null,
        results: [],
      };
      const manager = {
        delete: jest.fn().mockResolvedValue(undefined),
        create: jest.fn((_entity: unknown, data: unknown) => data),
        save: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue(undefined),
      };
      const ordersRepository = {
        findOne: jest.fn().mockResolvedValue(order),
      };
      const dataSource = {
        transaction: jest.fn((work: (em: typeof manager) => Promise<unknown>) => work(manager)),
      };

      const service = new LaboratoriesService(ordersRepository as never, dataSource as never);

      await service.saveResults(
        'lab-1',
        {
          results: [
            { parameter: 'WBC', value: 10.5, unit: '10^9/L', referenceMin: 6, referenceMax: 17 },
          ],
          resultText: 'Bình thường',
        },
        LAB_ACTOR,
      );

      expect(manager.update).toHaveBeenCalledWith(
        LabTestOrder,
        { id: 'lab-1' },
        expect.objectContaining({
          status: LabTestStatus.COMPLETED,
          technicianUserId: LAB_ACTOR.userId,
        }),
      );
    });
  });
});
