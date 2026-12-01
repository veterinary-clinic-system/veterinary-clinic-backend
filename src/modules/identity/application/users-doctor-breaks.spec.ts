import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { Doctor } from '@/modules/identity/domain/entities/doctor.entity';
import { User } from '@/modules/identity/domain/entities/user.entity';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';

describe('UsersService doctor breaks & updateDoctor branch sync (BUG-07 & BUG-14)', () => {
  const doctorOne: Partial<Doctor> = {
    id: 'doctor-1',
    userId: 'user-doc-1',
    branchId: 'branch-1',
    fullName: 'BS Nguyen Van A',
  };

  const doctorActor: AuthenticatedUser = {
    userId: 'user-doc-1',
    phone: '0900000001',
    role: Role.DOCTOR,
    branchId: 'branch-1',
  };

  const otherDoctorActor: AuthenticatedUser = {
    userId: 'user-doc-2',
    phone: '0900000002',
    role: Role.DOCTOR,
    branchId: 'branch-1',
  };

  const receptionistActor: AuthenticatedUser = {
    userId: 'user-rec-1',
    phone: '0900000003',
    role: Role.RECEPTIONIST,
    branchId: 'branch-1',
  };

  function createService(conflictCount = 0) {
    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(conflictCount),
    };
    const doctorsRepository = {
      findOne: jest.fn().mockResolvedValue(doctorOne),
    };
    const doctorBreaksRepository = {
      findOne: jest.fn(),
      create: jest.fn((data) => ({ id: 'break-1', ...data })),
      save: jest.fn((data) => Promise.resolve(data)),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const branchesRepository = {
      findOne: jest.fn().mockResolvedValue({ id: 'branch-2', branchName: 'Chi nhánh 2' }),
    };
    const appointmentsRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    };
    const txManager = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const dataSource = {
      transaction: jest.fn((cb: (m: typeof txManager) => Promise<unknown>) => cb(txManager)),
    };
    const redis = {
      del: jest.fn().mockResolvedValue(1),
    };
    const permissionsService = {
      getPermissionsForRole: jest.fn().mockResolvedValue(new Set()),
    };

    const service = new UsersService(
      {} as never,
      doctorsRepository as never,
      {} as never,
      doctorBreaksRepository as never,
      branchesRepository as never,
      appointmentsRepository as never,
      dataSource as never,
      {} as never,
      redis as never,
      permissionsService as never,
    );

    return {
      service,
      qb,
      doctorsRepository,
      doctorBreaksRepository,
      branchesRepository,
      appointmentsRepository,
      txManager,
      dataSource,
      redis,
    };
  }

  describe('createDoctorBreak', () => {
    it('allows a DOCTOR to create their own break and invalidates Redis availability cache', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);

      const saved = await service.createDoctorBreak(
        'doctor-1',
        { date: '2026-12-01', startTime: '12:00', endTime: '13:00', reason: 'Nghỉ trưa' },
        doctorActor,
      );

      expect(saved).toMatchObject({
        doctorId: 'doctor-1',
        date: '2026-12-01',
        startTime: '12:00',
        endTime: '13:00',
      });
      expect(doctorBreaksRepository.save).toHaveBeenCalledTimes(1);
      expect(redis.del).toHaveBeenCalledWith('availability:branch-1:doctor-1:2026-12-01');
    });

    it('forbids a DOCTOR from creating a break for another doctor', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);

      await expect(
        service.createDoctorBreak(
          'doctor-1',
          { date: '2026-12-01', startTime: '12:00', endTime: '13:00' },
          otherDoctorActor,
        ),
      ).rejects.toThrow(
        new ForbiddenException('Bác sĩ chỉ có thể quản lý lịch nghỉ của chính mình'),
      );

      expect(doctorBreaksRepository.save).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('rejects startTime >= endTime with 400 BadRequestException', async () => {
      const { service, doctorBreaksRepository } = createService(0);

      await expect(
        service.createDoctorBreak(
          'doctor-1',
          { date: '2026-12-01', startTime: '14:00', endTime: '13:00' },
          doctorActor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(doctorBreaksRepository.save).not.toHaveBeenCalled();
    });

    it('rejects with 409 ConflictException when active appointments overlap the break window', async () => {
      const { service, doctorBreaksRepository, redis } = createService(2);

      await expect(
        service.createDoctorBreak(
          'doctor-1',
          { date: '2026-12-01', startTime: '09:00', endTime: '11:00' },
          receptionistActor,
        ),
      ).rejects.toThrow(ConflictException);

      await expect(
        service.createDoctorBreak(
          'doctor-1',
          { date: '2026-12-01', startTime: '09:00', endTime: '11:00' },
          receptionistActor,
        ),
      ).rejects.toThrow(/2 lịch hẹn/);

      expect(doctorBreaksRepository.save).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });
  });

  describe('updateDoctorBreak', () => {
    const existingBreak = {
      id: 'break-1',
      doctorId: 'doctor-1',
      date: '2026-12-01',
      startTime: '12:00',
      endTime: '13:00',
      reason: 'Cũ',
    };

    it('forbids another DOCTOR from updating someone else’s break', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      await expect(
        service.updateDoctorBreak(
          'break-1',
          { startTime: '13:00', endTime: '14:00' },
          otherDoctorActor,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(doctorBreaksRepository.save).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('throws 409 ConflictException when updated break overlaps active appointments', async () => {
      const { service, doctorBreaksRepository, redis } = createService(1);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      await expect(
        service.updateDoctorBreak('break-1', { startTime: '09:00', endTime: '10:00' }, doctorActor),
      ).rejects.toThrow(ConflictException);

      expect(doctorBreaksRepository.save).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('invalidates both old and new dates in Redis when break date changes', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      const updated = await service.updateDoctorBreak(
        'break-1',
        { date: '2026-12-02', startTime: '14:00', endTime: '15:00', reason: 'Đổi ngày' },
        doctorActor,
      );

      expect(updated).toMatchObject({
        date: '2026-12-02',
        startTime: '14:00',
        endTime: '15:00',
        reason: 'Đổi ngày',
      });
      expect(redis.del).toHaveBeenCalledTimes(2);
      expect(redis.del).toHaveBeenCalledWith('availability:branch-1:doctor-1:2026-12-01');
      expect(redis.del).toHaveBeenCalledWith('availability:branch-1:doctor-1:2026-12-02');
    });

    it('invalidates only one Redis key when break date stays the same', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      await service.updateDoctorBreak('break-1', { endTime: '13:30' }, doctorActor);

      expect(redis.del).toHaveBeenCalledTimes(1);
      expect(redis.del).toHaveBeenCalledWith('availability:branch-1:doctor-1:2026-12-01');
    });
  });

  describe('deleteDoctorBreak', () => {
    const existingBreak = {
      id: 'break-1',
      doctorId: 'doctor-1',
      date: '2026-12-01',
      startTime: '12:00',
      endTime: '13:00',
    };

    it('loads break and doctor before deleting and forbids another DOCTOR', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      await expect(service.deleteDoctorBreak('break-1', otherDoctorActor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );

      expect(doctorBreaksRepository.delete).not.toHaveBeenCalled();
      expect(redis.del).not.toHaveBeenCalled();
    });

    it('deletes break and invalidates Redis cache when authorized', async () => {
      const { service, doctorBreaksRepository, redis } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue({ ...existingBreak });

      await service.deleteDoctorBreak('break-1', doctorActor);

      expect(doctorBreaksRepository.delete).toHaveBeenCalledWith('break-1');
      expect(redis.del).toHaveBeenCalledWith('availability:branch-1:doctor-1:2026-12-01');
    });

    it('throws NotFoundException when break does not exist', async () => {
      const { service, doctorBreaksRepository } = createService(0);
      doctorBreaksRepository.findOne.mockResolvedValue(null);

      await expect(
        service.deleteDoctorBreak('missing-id', receptionistActor),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('updateDoctor branchId synchronization (BUG-14)', () => {
    it('atomically syncs users.branch_id with doctors.branch_id in one transaction', async () => {
      const { service, dataSource, txManager } = createService(0);

      await service.updateDoctor('doctor-1', { branchId: 'branch-2' });

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(txManager.update).toHaveBeenCalledWith(
        Doctor,
        { id: 'doctor-1' },
        { branchId: 'branch-2' },
      );
      expect(txManager.update).toHaveBeenCalledWith(
        User,
        { id: 'user-doc-1' },
        { branchId: 'branch-2' },
      );
    });

    it('does not modify users.branch_id when branchId is not in update payload', async () => {
      const { service, txManager } = createService(0);

      await service.updateDoctor('doctor-1', { active: false });

      expect(txManager.update).toHaveBeenCalledTimes(1);
      expect(txManager.update).toHaveBeenCalledWith(Doctor, { id: 'doctor-1' }, { active: false });
    });
  });
});
