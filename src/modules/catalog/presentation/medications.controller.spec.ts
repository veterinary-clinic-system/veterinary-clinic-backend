import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContext } from '@nestjs/common';
import { IS_PUBLIC_KEY } from '@/shared/common/decorators/public.decorator';
import { PERMISSIONS_KEY } from '@/shared/common/decorators/require-permissions.decorator';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { JwtAuthGuard } from '@/shared/common/guards/jwt-auth.guard';
import { MedicationsController as LegacyMedicationsController } from '@/catalog/medications.controller';
import { ProductsService } from '@/modules/catalog/application/products.service';
import { MedicationsController } from './medications.controller';
import { ProductsController } from './products.controller';

describe('MedicationsController & ProductsController (BUG-09 / R2-19)', () => {
  const reflector = new Reflector();

  it('không gắn @Public() trên MedicationsController và ProductsController', () => {
    for (const ControllerClass of [MedicationsController, ProductsController]) {
      expect(reflector.get<boolean>(IS_PUBLIC_KEY, ControllerClass)).toBeUndefined();
      expect(
        reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          ControllerClass.prototype.findAll,
          ControllerClass,
        ]),
      ).toBeUndefined();
      expect(
        reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          ControllerClass.prototype.findOne,
          ControllerClass,
        ]),
      ).toBeUndefined();
    }
  });

  it('từ chối 401 qua JwtAuthGuard khi gọi findAll/findOne không xác thực', () => {
    const guard = new JwtAuthGuard(reflector);
    const makeContext = (handler: unknown, cls: unknown) =>
      ({
        getHandler: () => handler,
        getClass: () => cls,
      }) as unknown as ExecutionContext;

    for (const ControllerClass of [MedicationsController, ProductsController]) {
      expect(() =>
        guard.handleRequest(
          null,
          null,
          undefined,
          makeContext(ControllerClass.prototype.findAll, ControllerClass),
        ),
      ).toThrow(UnauthorizedException);
      expect(() =>
        guard.handleRequest(
          null,
          null,
          undefined,
          makeContext(ControllerClass.prototype.findOne, ControllerClass),
        ),
      ).toThrow(UnauthorizedException);
    }
  });

  it('yêu cầu Permission.CATALOG_VIEW trên findAll/findOne và CATALOG_MANAGE trên create/update', () => {
    for (const ControllerClass of [MedicationsController, ProductsController]) {
      expect(
        reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
          ControllerClass.prototype.findAll,
          ControllerClass,
        ]),
      ).toEqual([Permission.CATALOG_VIEW]);
      expect(
        reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
          ControllerClass.prototype.findOne,
          ControllerClass,
        ]),
      ).toEqual([Permission.CATALOG_VIEW]);
      expect(
        reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
          ControllerClass.prototype.create,
          ControllerClass,
        ]),
      ).toEqual([Permission.CATALOG_MANAGE]);
      expect(
        reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [
          ControllerClass.prototype.update,
          ControllerClass,
        ]),
      ).toEqual([Permission.CATALOG_MANAGE]);
    }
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

  describe('ẩn costPrice theo quyền (CATALOG_MANAGE / INVENTORY_IMPORT)', () => {
    const sampleMed = { id: 'med-1', unit: 'viên', costPrice: 12000, item: { unitPrice: 25000 } };
    const sampleProd = {
      id: 'prod-1',
      sku: 'SP001',
      costPrice: 80000,
      item: { unitPrice: 150000 },
    };

    const makeResolver = (permissions: Permission[]) => ({
      getPermissionsForRole: jest.fn().mockResolvedValue(new Set(permissions)),
    });

    it('gỡ hoàn toàn costPrice trên medications findAll/findOne với vai trò chỉ có CATALOG_VIEW', async () => {
      const medicationsService = {
        findAll: jest.fn().mockResolvedValue(new PaginatedResultDto([sampleMed], 1, 1, 20)),
        findOne: jest.fn().mockResolvedValue(sampleMed),
      };
      const controller = new MedicationsController(
        medicationsService as never,
        makeResolver([Permission.CATALOG_VIEW]),
      );
      const doctorActor = { userId: 'u-1', role: Role.DOCTOR } as never;

      const listRes = await controller.findAll(
        { page: 1, limit: 20, sortBy: 'costPrice' } as never,
        doctorActor,
      );
      expect(medicationsService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: undefined }),
      );
      expect('costPrice' in listRes.data[0]).toBe(false);
      expect(listRes.data[0]).toMatchObject({ id: 'med-1', unit: 'viên' });

      const oneRes = await controller.findOne('med-1', doctorActor);
      expect('costPrice' in oneRes).toBe(false);
    });

    it('giữ nguyên costPrice trên medications khi vai trò có CATALOG_MANAGE hoặc INVENTORY_IMPORT', async () => {
      const medicationsService = {
        findAll: jest.fn().mockResolvedValue(new PaginatedResultDto([sampleMed], 1, 1, 20)),
        findOne: jest.fn().mockResolvedValue(sampleMed),
      };
      const controller = new MedicationsController(
        medicationsService as never,
        makeResolver([Permission.CATALOG_VIEW, Permission.INVENTORY_IMPORT]),
      );
      const pharmacistActor = { userId: 'u-2', role: Role.PHARMACIST } as never;

      const listRes = await controller.findAll({ page: 1, limit: 20 } as never, pharmacistActor);
      expect((listRes.data[0] as { costPrice?: number }).costPrice).toBe(12000);

      const oneRes = await controller.findOne('med-1', pharmacistActor);
      expect((oneRes as { costPrice?: number }).costPrice).toBe(12000);
    });

    it('gỡ costPrice và vô hiệu sortBy=costPrice trên products với vai trò không đủ quyền', async () => {
      const productsService = {
        findAll: jest.fn().mockResolvedValue(new PaginatedResultDto([sampleProd], 1, 1, 20)),
        findOne: jest.fn().mockResolvedValue(sampleProd),
      };
      const controller = new ProductsController(
        productsService as never,
        makeResolver([Permission.CATALOG_VIEW]),
      );
      const receptionistActor = { userId: 'u-3', role: Role.RECEPTIONIST } as never;

      const listRes = await controller.findAll(
        { page: 1, limit: 20, sortBy: 'costPrice' } as never,
        receptionistActor,
      );
      expect(productsService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: undefined }),
        { includeCostPrice: false },
      );
      expect('costPrice' in listRes.data[0]).toBe(false);
      expect(listRes.data[0]).toMatchObject({ id: 'prod-1', sku: 'SP001' });

      const oneRes = await controller.findOne('prod-1', receptionistActor);
      expect('costPrice' in oneRes).toBe(false);
    });

    it('giữ costPrice và cho phép sortBy=costPrice trên products khi có CATALOG_MANAGE', async () => {
      const productsService = {
        findAll: jest.fn().mockResolvedValue(new PaginatedResultDto([sampleProd], 1, 1, 20)),
        findOne: jest.fn().mockResolvedValue(sampleProd),
      };
      const controller = new ProductsController(
        productsService as never,
        makeResolver([Permission.CATALOG_VIEW, Permission.CATALOG_MANAGE]),
      );
      const adminActor = { userId: 'u-4', role: Role.ADMIN } as never;

      const listRes = await controller.findAll(
        { page: 1, limit: 20, sortBy: 'costPrice' } as never,
        adminActor,
      );
      expect(productsService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: 'costPrice' }),
        { includeCostPrice: true },
      );
      expect((listRes.data[0] as { costPrice?: number }).costPrice).toBe(80000);
    });

    it('ProductsService.findAll bỏ qua sortBy=costPrice ở tầng service khi includeCostPrice=false', async () => {
      const qb = {
        innerJoinAndSelect: jest.fn().mockReturnThis(),
        leftJoinAndSelect: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      const service = new ProductsService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
      );

      await service.findAll({ page: 1, limit: 20, sortBy: 'costPrice' } as never, {
        includeCostPrice: false,
      });

      expect(qb.orderBy).toHaveBeenCalledWith('item.itemName', 'ASC');
    });
  });
});
