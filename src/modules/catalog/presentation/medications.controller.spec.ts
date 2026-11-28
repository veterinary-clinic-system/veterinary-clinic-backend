import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '@/shared/common/decorators/public.decorator';
import { PERMISSIONS_KEY } from '@/shared/common/decorators/require-permissions.decorator';
import { Permission } from '@/shared/common/enums/permission.enum';
import { MedicationsController as LegacyMedicationsController } from '@/catalog/medications.controller';
import { MedicationsController } from './medications.controller';

describe('MedicationsController (BUG-09)', () => {
  const reflector = new Reflector();

  it('không gắn @Public() trên controller, findAll và findOne', () => {
    expect(reflector.get<boolean>(IS_PUBLIC_KEY, MedicationsController)).toBeUndefined();
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        MedicationsController.prototype.findAll,
        MedicationsController,
      ]),
    ).toBeUndefined();
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        MedicationsController.prototype.findOne,
        MedicationsController,
      ]),
    ).toBeUndefined();
  });

  it('yêu cầu Permission.CATALOG_VIEW trên cả findAll (GET /) và findOne (GET /:id)', () => {
    expect(
      reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
        MedicationsController.prototype.findAll,
        MedicationsController,
      ]),
    ).toEqual([Permission.CATALOG_VIEW]);

    expect(
      reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
        MedicationsController.prototype.findOne,
        MedicationsController,
      ]),
    ).toEqual([Permission.CATALOG_VIEW]);
  });

  it('giữ nguyên Permission.CATALOG_MANAGE trên create và update', () => {
    expect(
      reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
        MedicationsController.prototype.create,
        MedicationsController,
      ]),
    ).toEqual([Permission.CATALOG_MANAGE]);

    expect(
      reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
        MedicationsController.prototype.update,
        MedicationsController,
      ]),
    ).toEqual([Permission.CATALOG_MANAGE]);
  });

  it('cũng gỡ hoàn toàn @Public() trên LegacyMedicationsController (src/catalog)', () => {
    expect(reflector.get<boolean>(IS_PUBLIC_KEY, LegacyMedicationsController)).toBeUndefined();
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        LegacyMedicationsController.prototype.findAll,
        LegacyMedicationsController,
      ]),
    ).toBeUndefined();
    expect(
      reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        LegacyMedicationsController.prototype.findOne,
        LegacyMedicationsController,
      ]),
    ).toBeUndefined();
  });

  it('ủy quyền gọi MedicationsService.findAll và findOne', async () => {
    const medicationsService = {
      findAll: jest.fn().mockResolvedValue({ data: [], total: 0 }),
      findOne: jest.fn().mockResolvedValue({ id: 'med-1' }),
    };
    const controller = new MedicationsController(medicationsService as never);

    await expect(controller.findAll({} as never)).resolves.toEqual({ data: [], total: 0 });
    await expect(controller.findOne('med-1')).resolves.toEqual({ id: 'med-1' });
    expect(medicationsService.findAll).toHaveBeenCalledTimes(1);
    expect(medicationsService.findOne).toHaveBeenCalledWith('med-1');
  });
});
