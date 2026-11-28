import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '@/shared/common/enums/role.enum';
import { RolesGuard } from './roles.guard';

describe('RolesGuard (BUG-15)', () => {
  it('ném ForbiddenException bằng tiếng Việt khi vai trò không được phép', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue([Role.ADMIN]),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user: { role: Role.PET_OWNER } }),
      }),
    } as unknown as ExecutionContext;

    expect(() => guard.canActivate(ctx)).toThrow(
      new ForbiddenException('Bạn không có quyền thực hiện thao tác này'),
    );
  });
});
