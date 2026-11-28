import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ThrottlerGuard } from '@nestjs/throttler';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PartyResolverService } from './party-resolver.service';
import { AppointmentsController } from '@/modules/scheduling/presentation/appointments.controller';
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
