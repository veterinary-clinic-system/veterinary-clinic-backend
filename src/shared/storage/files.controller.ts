import {
  BadRequestException,
  Controller,
  Inject,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { Public } from '@/shared/common/decorators/public.decorator';
import {
  DOCUMENT_CATEGORIES,
  FileCategory,
  IMAGE_CATEGORIES,
  parseFileCategory,
} from './file-category.enum';
import { FileUploadPermissionGuard } from './guards/file-upload-permission.guard';
import { PublicUploadCategoryGuard } from './guards/public-upload-category.guard';
import { STORAGE_PROVIDER, StorageProvider } from './ports/storage.port';

export const MAX_STANDARD_FILE_SIZE_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_FILE_SIZE_BYTES = 100 * 1024 * 1024;

export const IMAGE_MIME_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
export const VIDEO_MIME_TYPES: readonly string[] = ['video/mp4', 'video/quicktime', 'video/webm'];
export const DOCUMENT_MIME_TYPES: readonly string[] = [...IMAGE_MIME_TYPES, 'application/pdf'];

const UPLOAD_MULTER_OPTIONS = {
  storage: memoryStorage(),
  limits: { fileSize: MAX_VIDEO_FILE_SIZE_BYTES },
};

@ApiTags('files')
@Controller('files')
export class FilesController {
  constructor(
    @Inject(STORAGE_PROVIDER)
    private readonly storage: StorageProvider,
  ) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @UseGuards(ThrottlerGuard, FileUploadPermissionGuard)
  @Post('upload')
  @UseInterceptors(FileInterceptor('file', UPLOAD_MULTER_OPTIONS))
  async upload(@Query('category') category: string, @UploadedFile() file: Express.Multer.File) {
    return this.handleUpload(category, file);
  }

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(ThrottlerGuard, PublicUploadCategoryGuard)
  @Post('upload/public')
  @UseInterceptors(FileInterceptor('file', UPLOAD_MULTER_OPTIONS))
  async uploadPublic(
    @Query('category') category: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.handleUpload(category, file);
  }

  private async handleUpload(category: string, file: Express.Multer.File) {
    const fileCategory = parseFileCategory(category);

    if (!file) {
      throw new BadRequestException('Không có tệp nào được tải lên');
    }

    assertAllowedMimeType(fileCategory, file.mimetype);

    const maxSize =
      fileCategory === FileCategory.SYMPTOM_VIDEO
        ? MAX_VIDEO_FILE_SIZE_BYTES
        : MAX_STANDARD_FILE_SIZE_BYTES;
    if (file.size > maxSize) {
      throw new BadRequestException(`Kích thước tệp vượt quá giới hạn ${maxSize / 1024 / 1024} MB`);
    }

    return this.storage.save(fileCategory, file);
  }
}

function assertAllowedMimeType(category: FileCategory, mimetype: string): void {
  if (category === FileCategory.SYMPTOM_VIDEO) {
    if (!VIDEO_MIME_TYPES.includes(mimetype)) {
      throw new BadRequestException(
        `Danh mục video triệu chứng chỉ chấp nhận tệp video (MP4, MOV, WEBM); định dạng không được hỗ trợ: ${mimetype}`,
      );
    }
    return;
  }

  if (IMAGE_CATEGORIES.includes(category)) {
    if (!IMAGE_MIME_TYPES.includes(mimetype)) {
      throw new BadRequestException(
        `Danh mục "${category}" chỉ chấp nhận tệp ảnh (JPG, PNG, WEBP); định dạng không được hỗ trợ: ${mimetype}`,
      );
    }
    return;
  }

  if (DOCUMENT_CATEGORIES.includes(category)) {
    if (!DOCUMENT_MIME_TYPES.includes(mimetype)) {
      throw new BadRequestException(
        `Danh mục "${category}" chỉ chấp nhận ảnh (JPG, PNG, WEBP) hoặc tệp PDF; định dạng không được hỗ trợ: ${mimetype}`,
      );
    }
    return;
  }

  throw new BadRequestException(`Định dạng tệp không được hỗ trợ: ${mimetype}`);
}
