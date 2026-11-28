import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { FileCategory, PUBLIC_UPLOAD_CATEGORIES } from '@/shared/storage/file-category.enum';
import { PublicUploadCategoryGuard } from './public-upload-category.guard';

describe('PublicUploadCategoryGuard', () => {
  const guard = new PublicUploadCategoryGuard();

  function makeContext(category: unknown): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          query: category === undefined ? {} : { category },
        }),
      }),
    } as unknown as ExecutionContext;
  }

  it.each(PUBLIC_UPLOAD_CATEGORIES)('cho phép danh mục công khai %s', (category) => {
    expect(guard.canActivate(makeContext(category))).toBe(true);
  });

  const nonPublicCategories = Object.values(FileCategory).filter(
    (category) => !PUBLIC_UPLOAD_CATEGORIES.includes(category),
  );

  it.each(nonPublicCategories)(
    'trả 403 Forbidden tiếng Việt cho danh mục yêu cầu đăng nhập: %s',
    (category) => {
      expect(() => guard.canActivate(makeContext(category))).toThrow(ForbiddenException);
      expect(() => guard.canActivate(makeContext(category))).toThrow(
        /Danh mục tệp này yêu cầu đăng nhập/,
      );
    },
  );

  it.each([undefined, '', '   ', 'invalid-cat', ['symptom-photos', 'lab-results']])(
    'trả 400 BadRequest tiếng Việt khi thiếu hoặc sai danh mục: %p',
    (category) => {
      expect(() => guard.canActivate(makeContext(category))).toThrow(BadRequestException);
      expect(() => guard.canActivate(makeContext(category))).toThrow(/Danh mục tệp không hợp lệ/);
    },
  );
});
