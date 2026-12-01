import { NotFoundException } from '@nestjs/common';
import { UsersService } from './users.service';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { Specialization } from '@/shared/common/enums/specialization.enum';

describe('UsersService public doctor detail (FIX-13) & getMe permissions (FIX-16)', () => {
  function createService() {
    const qb = {
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getOne: jest.fn(),
      getMany: jest.fn(),
    };

    const usersRepository = {
      findOne: jest.fn(),
    };
    const doctorsRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
    };
    const doctorShiftsRepository = {
      find: jest.fn(),
    };
    const permissionsService = {
      getPermissionsForRole: jest.fn(),
    };

    const service = new UsersService(
      usersRepository as never,
      doctorsRepository as never,
      doctorShiftsRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      permissionsService as never,
    );

    return { service, qb, usersRepository, doctorShiftsRepository, permissionsService };
  }

  it('returns branch address/phone and active shifts without exposing doctor PII', async () => {
    const { service, qb, doctorShiftsRepository } = createService();
    qb.getOne.mockResolvedValue({
      id: 'doc-1',
      userId: 'user-doc-secret',
      fullName: 'BS Nguyễn Văn A',
      avatarUrl: '/images/doctors/a.png',
      yearOfStart: 2018,
      specialization: [Specialization.SURGERY],
      branch: {
        id: 'branch-q1',
        branchName: 'Chi nhánh Quận 1',
        address: '123 Lê Lợi, Quận 1, TP.HCM',
        phone: '02838221111',
      },
      user: {
        id: 'user-doc-secret',
        phone: '0909123456',
        email: 'secret@vetcare.vn',
      },
    });
    doctorShiftsRepository.find.mockResolvedValue([
      {
        id: 'shift-1',
        doctorId: 'doc-1',
        dayOfWeek: 1,
        startTime: '08:00',
        endTime: '12:00',
        active: true,
      },
      {
        id: 'shift-2',
        doctorId: 'doc-1',
        dayOfWeek: 3,
        startTime: '13:30',
        endTime: '17:30',
        active: true,
      },
    ]);

    const result = await service.findPublicDoctorById('doc-1');

    expect(doctorShiftsRepository.find).toHaveBeenCalledWith({
      where: { doctorId: 'doc-1', active: true },
      order: { dayOfWeek: 'ASC', startTime: 'ASC' },
    });
    expect(result).toEqual({
      id: 'doc-1',
      fullName: 'BS Nguyễn Văn A',
      avatarUrl: '/images/doctors/a.png',
      yearOfStart: 2018,
      specialization: [Specialization.SURGERY],
      branch: {
        id: 'branch-q1',
        branchName: 'Chi nhánh Quận 1',
        address: '123 Lê Lợi, Quận 1, TP.HCM',
        phone: '02838221111',
      },
      shifts: [
        { dayOfWeek: 1, startTime: '08:00', endTime: '12:00' },
        { dayOfWeek: 3, startTime: '13:30', endTime: '17:30' },
      ],
    });
    expect('userId' in result).toBe(false);
    expect('phone' in result).toBe(false);
    expect('email' in result).toBe(false);
    expect('breaks' in result).toBe(false);
  });

  it('throws NotFoundException when public doctor does not exist', async () => {
    const { service, qb } = createService();
    qb.getOne.mockResolvedValue(null);

    await expect(service.findPublicDoctorById('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('attaches effective role permissions to GET /users/me response', async () => {
    const { service, usersRepository, permissionsService } = createService();
    usersRepository.findOne.mockResolvedValue({
      id: 'user-rec-1',
      phone: '0900000003',
      fullName: 'Lễ tân 1',
      role: Role.RECEPTIONIST,
      branchId: 'branch-1',
      active: true,
      doctorProfile: null,
    });
    permissionsService.getPermissionsForRole.mockResolvedValue(
      new Set([Permission.QUEUE_VIEW, Permission.QUEUE_MANAGE, Permission.POS_SELL]),
    );

    const me = await service.getMe('user-rec-1');

    expect(permissionsService.getPermissionsForRole).toHaveBeenCalledWith(Role.RECEPTIONIST);
    expect(me.permissions).toEqual([
      Permission.QUEUE_VIEW,
      Permission.QUEUE_MANAGE,
      Permission.POS_SELL,
    ]);
  });
});
