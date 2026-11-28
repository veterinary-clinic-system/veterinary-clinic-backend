import 'reflect-metadata';
import { UsersController } from './users.controller';
import { ROLES_KEY } from '@/shared/common/decorators/roles.decorator';
import { PERMISSIONS_KEY } from '@/shared/common/decorators/require-permissions.decorator';
import { Role } from '@/shared/common/enums/role.enum';
import { Permission } from '@/shared/common/enums/permission.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';

describe('UsersController doctor breaks RBAC & delegation (BUG-07)', () => {
  const expectedBreakRoles = [Role.ADMIN, Role.MANAGER, Role.RECEPTIONIST, Role.DOCTOR];

  it('allows ADMIN, MANAGER, RECEPTIONIST, DOCTOR with APPOINTMENT_VIEW on GET doctors/:id/breaks', () => {
    const roles = Reflect.getMetadata(ROLES_KEY, UsersController.prototype.getDoctorBreaks);
    const permissions = Reflect.getMetadata(
      PERMISSIONS_KEY,
      UsersController.prototype.getDoctorBreaks,
    );

    expect(roles).toEqual(expectedBreakRoles);
    expect(permissions).toEqual([Permission.APPOINTMENT_VIEW]);
  });

  it('allows ADMIN, MANAGER, RECEPTIONIST, DOCTOR with APPOINTMENT_UPDATE on create/update/delete doctor breaks', () => {
    for (const method of [
      UsersController.prototype.createDoctorBreak,
      UsersController.prototype.updateDoctorBreak,
      UsersController.prototype.deleteDoctorBreak,
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, method)).toEqual(expectedBreakRoles);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, method)).toEqual([Permission.APPOINTMENT_UPDATE]);
    }
  });

  it('forwards actor to UsersService for create, update, and delete doctor breaks', async () => {
    const usersService = {
      createDoctorBreak: jest.fn().mockResolvedValue({ id: 'break-1' }),
      updateDoctorBreak: jest.fn().mockResolvedValue({ id: 'break-1' }),
      deleteDoctorBreak: jest.fn().mockResolvedValue(undefined),
    };
    const controller = new UsersController(usersService as never);
    const actor: AuthenticatedUser = {
      userId: 'user-doc-1',
      phone: '0900000001',
      role: Role.DOCTOR,
      branchId: 'branch-1',
    };

    const createDto = { date: '2026-12-01', startTime: '12:00', endTime: '13:00' };
    await controller.createDoctorBreak('doctor-1', createDto, actor);
    expect(usersService.createDoctorBreak).toHaveBeenCalledWith('doctor-1', createDto, actor);

    const updateDto = { startTime: '13:00', endTime: '14:00' };
    await controller.updateDoctorBreak('break-1', updateDto, actor);
    expect(usersService.updateDoctorBreak).toHaveBeenCalledWith('break-1', updateDto, actor);

    await controller.deleteDoctorBreak('break-1', actor);
    expect(usersService.deleteDoctorBreak).toHaveBeenCalledWith('break-1', actor);
  });
});
