import 'reflect-metadata';
import { ConflictException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ThrottlerGuard } from '@nestjs/throttler';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PartyResolverService } from './party-resolver.service';
import { AppointmentsController } from '@/modules/scheduling/presentation/appointments.controller';
import { CreateWalkInDto } from '@/modules/scheduling/presentation/dto/create-walk-in.dto';
import { LookupOwnerDto } from '@/modules/scheduling/presentation/dto/lookup-owner.dto';
import { IS_PUBLIC_KEY } from '@/shared/common/decorators/public.decorator';
import { Role } from '@/shared/common/enums/role.enum';

describe('Owner lookup PII protection (BUG-11 BE)', () => {
  function createService(user: { id: string; active: boolean; fullName?: string } | null) {
    const usersRepository = {
      findOne: jest.fn().mockResolvedValue(user),
    };
    const service = new PartyResolverService(usersRepository as never, {} as never, {} as never);
    return { service, usersRepository };
  }

  it('returns only { found: true } without fullName for an active PET_OWNER', async () => {
    const { service, usersRepository } = createService({
      id: 'owner-1',
      active: true,
      fullName: 'Nguyễn Văn Bí Mật',
    });

    const result = await service.lookupOwnerForBooking('0912345678');

    expect(result).toEqual({ found: true });
    expect('fullName' in result).toBe(false);
    expect(usersRepository.findOne).toHaveBeenCalledWith({
      where: { phone: '0912345678', role: Role.PET_OWNER },
      select: { id: true, active: true },
    });
  });

  it('returns only { found: false } without fullName when owner is inactive or missing', async () => {
    const inactive = createService({ id: 'owner-2', active: false, fullName: 'Ẩn' });
    const inactiveRes = await inactive.service.lookupOwnerForBooking('0912345678');
    expect(inactiveRes).toEqual({ found: false });
    expect('fullName' in inactiveRes).toBe(false);

    const missing = createService(null);
    const missingRes = await missing.service.lookupOwnerForBooking('0999999999');
    expect(missingRes).toEqual({ found: false });
    expect('fullName' in missingRes).toBe(false);
  });

  it('validates VN phone format on LookupOwnerDto with Vietnamese message', async () => {
    const validDto = plainToInstance(LookupOwnerDto, { phone: '0912345678' });
    await expect(validate(validDto)).resolves.toHaveLength(0);

    const invalidDto = plainToInstance(LookupOwnerDto, { phone: '12345' });
    const errors = await validate(invalidDto);
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints?.isPhoneNumber).toBe('Số điện thoại không hợp lệ');
  });

  it('keeps @Public() and ThrottlerGuard on GET /appointments/owner-lookup', () => {
    const handler = AppointmentsController.prototype.lookupOwner;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler);
    expect(guards).toContain(ThrottlerGuard);
  });
});

describe('Walk-in owner email & address creation (FIX-14)', () => {
  it('persists trimmed email and address when creating a new walk-in owner', async () => {
    const usersRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => ({ id: 'owner-new', ...data })),
      save: jest.fn(async (data) => data),
    };
    const service = new PartyResolverService(usersRepository as never, {} as never, {} as never);

    const owner = await service.resolveOwner(
      '0912345678',
      ' Trần Thị B ',
      ' b@example.com ',
      ' 45 Hai Bà Trưng, Q1 ',
    );

    expect(owner).toMatchObject({
      phone: '0912345678',
      fullName: 'Trần Thị B',
      email: 'b@example.com',
      address: '45 Hai Bà Trưng, Q1',
      role: Role.PET_OWNER,
    });
  });

  it('rejects duplicate email when creating a new walk-in owner', async () => {
    const usersRepository = {
      findOne: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'other-user', email: 'taken@example.com' }),
      create: jest.fn(),
      save: jest.fn(),
    };
    const service = new PartyResolverService(usersRepository as never, {} as never, {} as never);

    await expect(
      service.resolveOwner('0912345678', 'Khách mới', 'taken@example.com', 'Q1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(usersRepository.save).not.toHaveBeenCalled();
  });

  it('accepts optional ownerEmail and ownerAddress and normalizes phone on CreateWalkInDto', async () => {
    const dto = plainToInstance(CreateWalkInDto, {
      branchId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      phone: '+84 912 345 678',
      petId: '33333333-3333-4333-8333-333333333333',
      ownerEmail: 'walkin@example.com',
      ownerAddress: '123 Lê Lợi, Q1',
    });

    expect(dto.phone).toBe('0912345678');
    await expect(validate(dto)).resolves.toHaveLength(0);

    const invalidEmailDto = plainToInstance(CreateWalkInDto, {
      branchId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      phone: '0912345678',
      petId: '33333333-3333-4333-8333-333333333333',
      ownerEmail: 'not-an-email',
    });
    const errors = await validate(invalidEmailDto);
    expect(errors.some((e) => e.property === 'ownerEmail')).toBe(true);
  });
});
