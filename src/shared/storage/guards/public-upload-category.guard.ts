import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { PUBLIC_UPLOAD_CATEGORIES, parseFileCategory } from '@/shared/storage/file-category.enum';

@Injectable()
export class PublicUploadCategoryGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const category = parseFileCategory(request.query?.category);

    if (!PUBLIC_UPLOAD_CATEGORIES.includes(category)) {
      throw new ForbiddenException('Danh mục tệp này yêu cầu đăng nhập');
    }

    return true;
  }
}
