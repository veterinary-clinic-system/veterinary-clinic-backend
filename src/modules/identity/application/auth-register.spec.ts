import { ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';

describe('AuthService.registerPetOwner - khong cho dang ky de len tai khoan da co', () => {
  function makeService(existing: Record<string, unknown> | null) {
    const qb = {
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(existing),
    };
    const usersRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      create: jest.fn((data) => ({ id: 'user-new', ...data })),
      save: jest.fn(async (u) => u),
    };
    const permissionsService = {
      getPermissionsForRole: jest.fn().mockResolvedValue(new Set()),
    };
    const service = new AuthService(
      usersRepository as never,
      null as never,
      null as never,
      null as never,
      null as never,
      permissionsService as never,
    );
    const issueTokenPair = jest
      .spyOn(service as never as { issueTokenPair: () => unknown }, 'issueTokenPair')
      .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' } as never);
    return { service, usersRepository, qb, issueTokenPair };
  }

  const dto = { phone: '0911111111', password: 'Moi@12345', fullName: 'Ke la' };

  it('doc ca passwordHash (cot select:false) khi tim theo so dien thoai', async () => {
    const { service, qb } = makeService(null);
    await service.registerPetOwner(dto as never);
    expect(qb.addSelect).toHaveBeenCalledWith('user.passwordHash');
  });

  it('tu choi khi so dien thoai da co mat khau', async () => {
    const { service, usersRepository } = makeService({
      id: 'u1',
      phone: dto.phone,
      role: Role.PET_OWNER,
      passwordHash: '$2b$12$hash',
    });
    await expect(service.registerPetOwner(dto as never)).rejects.toBeInstanceOf(ConflictException);
    expect(usersRepository.save).not.toHaveBeenCalled();
  });

  it('tu choi khi so dien thoai thuoc tai khoan nhan vien chua dat mat khau', async () => {
    const { service, usersRepository } = makeService({
      id: 'u2',
      phone: dto.phone,
      role: Role.DOCTOR,
      passwordHash: null,
    });
    await expect(service.registerPetOwner(dto as never)).rejects.toBeInstanceOf(ConflictException);
    expect(usersRepository.save).not.toHaveBeenCalled();
  });

  it('cho chu nuoi vang lai (chua co mat khau) nhan lai ho so cua minh', async () => {
    const walkIn = { id: 'u3', phone: dto.phone, role: Role.PET_OWNER, passwordHash: null };
    const { service, usersRepository } = makeService(walkIn);
    await service.registerPetOwner(dto as never);
    expect(usersRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u3', fullName: 'Ke la', passwordHash: expect.any(String) }),
    );
  });

  it('tao tai khoan moi khi so dien thoai chua ton tai', async () => {
    const { service, usersRepository } = makeService(null);
    await service.registerPetOwner(dto as never);
    expect(usersRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ phone: dto.phone, role: Role.PET_OWNER }),
    );
  });
});

describe('AuthService login & refresh user permissions payload (FIX-16)', () => {
  function makeAuthService(user: Record<string, unknown>, grantedPermissions: Permission[]) {
    const qb = {
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(user),
    };
    const usersRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(qb),
      findOne: jest.fn().mockResolvedValue(user),
    };
    const refreshTokensRepository = {
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => data),
      findOne: jest.fn(),
    };
    const jwtService = {
      signAsync: jest.fn().mockResolvedValueOnce('access-jwt').mockResolvedValueOnce('refresh-jwt'),
      verifyAsync: jest.fn(),
    };
    const configService = {
      get: jest.fn((key: string, fallback?: string) => {
        if (key === 'jwt.refreshExpiresIn') return '7d';
        return fallback ?? 'secret';
      }),
    };
    const auditRecorder = { record: jest.fn() };
    const permissionsService = {
      getPermissionsForRole: jest.fn().mockResolvedValue(new Set(grantedPermissions)),
    };

    const service = new AuthService(
      usersRepository as never,
      refreshTokensRepository as never,
      jwtService as never,
      configService as never,
      auditRecorder as never,
      permissionsService as never,
    );

    return { service, refreshTokensRepository, jwtService, permissionsService };
  }

  it('tra ve user kem permissions va khong lo passwordHash khi dang nhap', async () => {
    const passwordHash = await bcrypt.hash('Secret@123', 4);
    const receptionist = {
      id: 'rec-1',
      phone: '0900000003',
      email: 'letan@vetcare.vn',
      fullName: 'Lễ tân A',
      avatarUrl: '/images/staff.png',
      role: Role.RECEPTIONIST,
      branchId: 'branch-1',
      active: true,
      passwordHash,
    };
    const { service, permissionsService } = makeAuthService(receptionist, [
      Permission.QUEUE_VIEW,
      Permission.QUEUE_MANAGE,
      Permission.POS_SELL,
    ]);

    const result = await service.login({ phone: '0900000003', password: 'Secret@123' });

    expect(permissionsService.getPermissionsForRole).toHaveBeenCalledWith(Role.RECEPTIONIST);
    expect(result.accessToken).toBe('access-jwt');
    expect(result.refreshToken).toBe('refresh-jwt');
    expect(result.user).toEqual({
      id: 'rec-1',
      phone: '0900000003',
      email: 'letan@vetcare.vn',
      fullName: 'Lễ tân A',
      avatarUrl: '/images/staff.png',
      role: Role.RECEPTIONIST,
      branchId: 'branch-1',
      active: true,
      permissions: [Permission.QUEUE_VIEW, Permission.QUEUE_MANAGE, Permission.POS_SELL],
    });
    expect('passwordHash' in result.user).toBe(false);
  });

  it('tra ve user kem permissions khi refresh token', async () => {
    const { createHash } = await import('crypto');
    const oldToken = 'old-refresh-token';
    const user = {
      id: 'rec-1',
      phone: '0900000003',
      email: null,
      fullName: 'Lễ tân A',
      avatarUrl: '/images/staff.png',
      role: Role.RECEPTIONIST,
      branchId: 'branch-1',
      active: true,
    };
    const { service, refreshTokensRepository, jwtService } = makeAuthService(user, [
      Permission.QUEUE_VIEW,
      Permission.POS_SELL,
    ]);
    jwtService.verifyAsync.mockResolvedValue({ sub: 'rec-1', jti: 'token-1' });
    refreshTokensRepository.findOne.mockResolvedValue({
      id: 'token-1',
      revokedAt: null,
      tokenHash: createHash('sha256').update(oldToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
      user,
    });

    const result = await service.refresh(oldToken);

    expect(result.user.permissions).toEqual([Permission.QUEUE_VIEW, Permission.POS_SELL]);
    expect(result.user.role).toBe(Role.RECEPTIONIST);
  });
});
