import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import {
  ROLE_PERMISSIONS_RESOLVER,
  RolePermissionsResolver,
} from '@/shared/common/ports/role-permissions.port';
import { FileCategory, parseFileCategory } from '@/shared/storage/file-category.enum';

@Injectable()
export class FileUploadPermissionGuard implements CanActivate {
  constructor(
    @Inject(ROLE_PERMISSIONS_RESOLVER)
    private readonly permissionsResolver: RolePermissionsResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser | undefined = request.user;

    if (!user) {
      throw new UnauthorizedException('Vui lòng đăng nhập để tải tệp lên');
    }

    const category = parseFileCategory(request.query?.category);

    switch (category) {
      case FileCategory.SYMPTOM_PHOTO:
      case FileCategory.SYMPTOM_VIDEO:
      case FileCategory.USER_AVATAR:
      case FileCategory.CHAT_IMAGE:
        return true;

      case FileCategory.PET_AVATAR:
        if (user.role === Role.PET_OWNER) {
          return true;
        }
        return this.assertHasAnyPermission(user.role, [
          Permission.PET_CREATE,
          Permission.PET_UPDATE,
        ]);

      case FileCategory.DOCTOR_AVATAR:
      case FileCategory.EMPLOYEE_AVATAR:
        return this.assertHasAnyPermission(user.role, [Permission.EMPLOYEE_MANAGE]);

      case FileCategory.CATALOG_IMAGE:
        return this.assertHasAnyPermission(user.role, [Permission.CATALOG_MANAGE]);

      case FileCategory.BRANCH_IMAGE:
        return this.assertHasAnyPermission(user.role, [Permission.BRANCH_MANAGE]);

      case FileCategory.EXAM_ATTACHMENT:
        return this.assertHasAnyPermission(user.role, [
          Permission.MEDICAL_RECORD_CREATE,
          Permission.MEDICAL_RECORD_UPDATE,
        ]);

      case FileCategory.LAB_RESULT:
        return this.assertHasAnyPermission(user.role, [Permission.LABORATORY_RESULT_ENTER]);

      default: {
        const exhaustiveCheck: never = category;
        throw new ForbiddenException(
          `Danh mục tệp không được hỗ trợ phân quyền: ${String(exhaustiveCheck)}`,
        );
      }
    }
  }

  private async assertHasAnyPermission(
    role: Role,
    requiredAny: readonly Permission[],
  ): Promise<boolean> {
    const granted = await this.permissionsResolver.getPermissionsForRole(role);
    const hasPermission = requiredAny.some((permission) => granted.has(permission));

    if (!hasPermission) {
      throw new ForbiddenException('Bạn không có quyền tải tệp lên danh mục này');
    }

    return true;
  }
}
