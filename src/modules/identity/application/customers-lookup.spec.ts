import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { In } from 'typeorm';
import { CustomersController } from '@/modules/identity/presentation/customers.controller';
import { CustomersService, normalizeLookupPhone } from './customers.service';
import { PERMISSIONS_KEY } from '@/shared/common/decorators/require-permissions.decorator';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';

describe('CustomersController & CustomersService phone lookup (FIX-14)', () => {
  it('declares GET /customers/lookup BEFORE GET /customers/:id with CUSTOMER_VIEW and PET_VIEW', () => {
    const proto = CustomersController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto);
    const lookupIndex = methodNames.indexOf('lookupByPhone');
    const findOneIndex = methodNames.indexOf('findOne');

    expect(lookupIndex).toBeGreaterThan(-1);
    expect(findOneIndex).toBeGreaterThan(-1);
    expect(lookupIndex).toBeLessThan(findOneIndex);

    expect(Reflect.getMetadata(PATH_METADATA, proto.lookupByPhone)).toBe('lookup');
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.lookupByPhone)).toEqual([
      Permission.CUSTOMER_VIEW,
      Permission.PET_VIEW,
    ]);
  });

  it('normalizes whitespace, separators, and +84 prefix to 0...', () => {
    expect(normalizeLookupPhone(' 0912 345 678 ')).toBe('0912345678');
    expect(normalizeLookupPhone('+84 912-345.678')).toBe('0912345678');
    expect(normalizeLookupPhone('84912345678')).toBe('0912345678');
    expect(normalizeLookupPhone('   ')).toBe('');
  });

  function createService() {
    const usersRepository = { findOne: jest.fn() };
    const petsRepository = { find: jest.fn() };
    const service = new CustomersService(
      usersRepository as never,
      petsRepository as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, usersRepository, petsRepository };
  }

  it('returns full customer summary and pets when phone matches', async () => {
    const { service, usersRepository, petsRepository } = createService();
    usersRepository.findOne.mockResolvedValue({
      id: 'cust-1',
      customerCode: 'KH00001',
      fullName: 'Nguyễn Văn A',
      phone: '0912345678',
      email: 'a@example.com',
      address: '12 Nguyễn Huệ, Q1',
      active: true,
    });
    const pets = [{ id: 'pet-1', name: 'Milo', ownerId: 'cust-1' }];
    petsRepository.find.mockResolvedValue(pets);

    const result = await service.lookupByPhone('+84 912 345 678');

    expect(usersRepository.findOne).toHaveBeenCalledWith({
      where: {
        phone: In(['0912345678', '+84912345678']),
        role: Role.PET_OWNER,
      },
    });
    expect(petsRepository.find).toHaveBeenCalledWith({
      where: { ownerId: 'cust-1' },
      relations: ['breed', 'breed.species'],
      order: { createdAt: 'DESC' },
    });
    expect(result).toEqual({
      found: true,
      customer: {
        id: 'cust-1',
        customerCode: 'KH00001',
        fullName: 'Nguyễn Văn A',
        phone: '0912345678',
        email: 'a@example.com',
        address: '12 Nguyễn Huệ, Q1',
        isActive: true,
      },
      pets,
    });
  });

  it('returns isActive: false when a deactivated customer matches', async () => {
    const { service, usersRepository, petsRepository } = createService();
    usersRepository.findOne.mockResolvedValue({
      id: 'cust-2',
      customerCode: null,
      fullName: 'Khách đã khóa',
      phone: '0900000011',
      email: null,
      address: null,
      active: false,
    });
    petsRepository.find.mockResolvedValue([]);

    const result = await service.lookupByPhone('0900000011');

    expect(result).toEqual({
      found: true,
      customer: {
        id: 'cust-2',
        customerCode: null,
        fullName: 'Khách đã khóa',
        phone: '0900000011',
        email: null,
        address: null,
        isActive: false,
      },
      pets: [],
    });
  });

  it('returns found: false without querying DB when phone is blank', async () => {
    const { service, usersRepository, petsRepository } = createService();

    const result = await service.lookupByPhone('   ');

    expect(result).toEqual({ found: false, customer: null, pets: [] });
    expect(usersRepository.findOne).not.toHaveBeenCalled();
    expect(petsRepository.find).not.toHaveBeenCalled();
  });
});
