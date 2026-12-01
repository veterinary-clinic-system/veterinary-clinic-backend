import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { RolePermissionsResolver } from '@/shared/common/ports/role-permissions.port';
import { FileCategory } from '@/shared/storage/file-category.enum';
import { FileUploadPermissionGuard } from './file-upload-permission.guard';

describe('FileUploadPermissionGuard', () => {
  function makeContext(category: unknown, user?: Partial<AuthenticatedUser>): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          user: user
            ? {
                userId: 'user-1',
                phone: '0900000000',
                role: Role.STAFF,
                branchId: null,
                ...user,
              }
            : undefined,
          query: category === undefined ? {} : { category },
        }),
      }),
    } as unknown as ExecutionContext;
  }

  function makeResolver(granted: Permission[]): RolePermissionsResolver {
    return {
      getPermissionsForRole: jest.fn().mockResolvedValue(new Set(granted)),
    };
  }

  it('trả 401 Unauthorized khi chưa có request.user', async () => {
    const resolver = makeResolver([]);
    const guard = new FileUploadPermissionGuard(resolver);

    await expect(
      guard.canActivate(makeContext(FileCategory.SYMPTOM_PHOTO, undefined)),
    ).rejects.toThrow(UnauthorizedException);
    expect(resolver.getPermissionsForRole).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '   ', 'unknown-category', ['lab-results', 'chat-images']])(
    'trả 400 BadRequest với thông báo tiếng Việt khi category không hợp lệ: %p',
    async (category) => {
      const resolver = makeResolver([]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(guard.canActivate(makeContext(category, { role: Role.ADMIN }))).rejects.toThrow(
        BadRequestException,
      );
      await expect(guard.canActivate(makeContext(category, { role: Role.ADMIN }))).rejects.toThrow(
        /Danh mục tệp không hợp lệ/,
      );
    },
  );

  it.each([
    FileCategory.SYMPTOM_PHOTO,
    FileCategory.SYMPTOM_VIDEO,
    FileCategory.USER_AVATAR,
    FileCategory.CHAT_IMAGE,
  ])('cho phép mọi tài khoản đã đăng nhập tải lên danh mục %s', async (category) => {
    const resolver = makeResolver([]);
    const guard = new FileUploadPermissionGuard(resolver);

    await expect(guard.canActivate(makeContext(category, { role: Role.PET_OWNER }))).resolves.toBe(
      true,
    );
    await expect(guard.canActivate(makeContext(category, { role: Role.STAFF }))).resolves.toBe(
      true,
    );
    expect(resolver.getPermissionsForRole).not.toHaveBeenCalled();
  });

  describe('pet-avatars', () => {
    it('cho phép PET_OWNER không cần tra ma trận quyền nhân viên', async () => {
      const resolver = makeResolver([]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.PET_AVATAR, { role: Role.PET_OWNER })),
      ).resolves.toBe(true);
      expect(resolver.getPermissionsForRole).not.toHaveBeenCalled();
    });

    it.each([Permission.PET_CREATE, Permission.PET_UPDATE])(
      'cho phép nhân viên có quyền %s',
      async (permission) => {
        const resolver = makeResolver([permission]);
        const guard = new FileUploadPermissionGuard(resolver);

        await expect(
          guard.canActivate(makeContext(FileCategory.PET_AVATAR, { role: Role.DOCTOR })),
        ).resolves.toBe(true);
      },
    );

    it('trả 403 Forbidden khi nhân viên thiếu cả PET_CREATE lẫn PET_UPDATE', async () => {
      const resolver = makeResolver([Permission.PET_VIEW]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.PET_AVATAR, { role: Role.STAFF })),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        guard.canActivate(makeContext(FileCategory.PET_AVATAR, { role: Role.STAFF })),
      ).rejects.toThrow(/Bạn không có quyền tải tệp lên danh mục này/);
    });
  });

  describe.each([FileCategory.DOCTOR_AVATAR, FileCategory.EMPLOYEE_AVATAR])('%s', (category) => {
    it('cho phép tài khoản có quyền EMPLOYEE_MANAGE', async () => {
      const resolver = makeResolver([Permission.EMPLOYEE_MANAGE]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(guard.canActivate(makeContext(category, { role: Role.MANAGER }))).resolves.toBe(
        true,
      );
    });

    it('trả 403 Forbidden khi thiếu quyền EMPLOYEE_MANAGE', async () => {
      const resolver = makeResolver([Permission.CATALOG_VIEW]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(category, { role: Role.RECEPTIONIST })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('catalog-images', () => {
    it('cho phép tài khoản có quyền CATALOG_MANAGE', async () => {
      const resolver = makeResolver([Permission.CATALOG_MANAGE]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.CATALOG_IMAGE, { role: Role.PHARMACIST })),
      ).resolves.toBe(true);
    });

    it('trả 403 Forbidden khi chỉ có CATALOG_VIEW hoặc là PET_OWNER', async () => {
      const resolver = makeResolver([Permission.CATALOG_VIEW]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.CATALOG_IMAGE, { role: Role.STAFF })),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        guard.canActivate(makeContext(FileCategory.CATALOG_IMAGE, { role: Role.PET_OWNER })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('branch-images', () => {
    it('cho phép tài khoản có quyền BRANCH_MANAGE', async () => {
      const resolver = makeResolver([Permission.BRANCH_MANAGE]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.BRANCH_IMAGE, { role: Role.ADMIN })),
      ).resolves.toBe(true);
    });

    it('trả 403 Forbidden khi thiếu quyền BRANCH_MANAGE', async () => {
      const resolver = makeResolver([Permission.CATALOG_MANAGE]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.BRANCH_IMAGE, { role: Role.RECEPTIONIST })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('exam-attachments', () => {
    it.each([Permission.MEDICAL_RECORD_CREATE, Permission.MEDICAL_RECORD_UPDATE])(
      'cho phép tài khoản có quyền %s',
      async (permission) => {
        const resolver = makeResolver([permission]);
        const guard = new FileUploadPermissionGuard(resolver);

        await expect(
          guard.canActivate(makeContext(FileCategory.EXAM_ATTACHMENT, { role: Role.DOCTOR })),
        ).resolves.toBe(true);
      },
    );

    it('trả 403 Forbidden khi chỉ có MEDICAL_RECORD_VIEW', async () => {
      const resolver = makeResolver([Permission.MEDICAL_RECORD_VIEW]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.EXAM_ATTACHMENT, { role: Role.RECEPTIONIST })),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('lab-results', () => {
    it('cho phép tài khoản có quyền LABORATORY_RESULT_ENTER', async () => {
      const resolver = makeResolver([Permission.LABORATORY_RESULT_ENTER]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.LAB_RESULT, { role: Role.DOCTOR })),
      ).resolves.toBe(true);
    });

    it('trả 403 Forbidden khi thiếu LABORATORY_RESULT_ENTER', async () => {
      const resolver = makeResolver([Permission.LABORATORY_VIEW]);
      const guard = new FileUploadPermissionGuard(resolver);

      await expect(
        guard.canActivate(makeContext(FileCategory.LAB_RESULT, { role: Role.STAFF })),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
