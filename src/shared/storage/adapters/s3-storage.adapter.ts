import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { FileCategory } from '@/shared/storage/file-category.enum';
import { normalizeForStorage } from '@/shared/storage/image-normalizer';
import { StorageProvider, StoredFile } from '@/shared/storage/ports/storage.port';

/**
 * Lưu tệp vào kho đối tượng chuẩn S3 (AWS S3, Cloudflare R2, MinIO...); tệp được phục vụ
 * qua `S3_PUBLIC_BASE_URL` (CloudFront OAC hoặc Custom Domain của R2). Khoá đối tượng luôn
 * bắt đầu bằng `S3_KEY_PREFIX` (mặc định `media`).
 *
 * Thiếu cấu hình (máy dev, CI) thì API vẫn chạy: chỉ riêng việc tải tệp lên trả 503, và
 * `/health` báo mục `storage` là down.
 */
export class S3StorageAdapter implements StorageProvider {
  private readonly logger = new Logger(S3StorageAdapter.name);
  private readonly target: {
    client: S3Client;
    bucket: string;
    prefix: string;
    publicBaseUrl: string;
  } | null;

  constructor(configService: ConfigService) {
    const bucket = configService.get<string>('files.s3.bucket');
    const endpoint = configService.get<string>('files.s3.endpoint');
    const region = configService.get<string>('files.s3.region') || (endpoint ? 'auto' : undefined);
    const forcePathStyle = configService.get<boolean>('files.s3.forcePathStyle') ?? false;
    const publicBaseUrl = configService.get<string>('files.s3.publicBaseUrl');
    if (!bucket || !region || !publicBaseUrl) {
      this.target = null;
      this.logger.warn(
        'S3 storage is not configured: uploads are disabled. Set S3_BUCKET, ' +
          'S3_REGION (or S3_ENDPOINT) and S3_PUBLIC_BASE_URL ' +
          '(credentials come from AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY).',
      );
      return;
    }

    this.target = {
      client: new S3Client({
        region,
        ...(endpoint
          ? {
              endpoint,
              forcePathStyle,
              // Kho S3-compatible như Cloudflare R2 / MinIO không phải lúc nào cũng chấp nhận
              // checksum header mặc định mới của AWS SDK v3 cho PutObject.
              requestChecksumCalculation: 'WHEN_REQUIRED',
              responseChecksumValidation: 'WHEN_REQUIRED',
            }
          : {}),
      }),
      bucket,
      prefix: (configService.get<string>('files.s3.keyPrefix') ?? 'media').replace(
        /^\/+|\/+$/g,
        '',
      ),
      publicBaseUrl: publicBaseUrl.replace(/\/+$/, ''),
    };
  }

  async save(category: FileCategory, file: Express.Multer.File): Promise<StoredFile> {
    if (!this.target) {
      throw new ServiceUnavailableException(
        'Máy chủ chưa cấu hình kho lưu trữ tệp (S3), chưa thể tải ảnh/video lên.',
      );
    }
    const { client, bucket, prefix, publicBaseUrl } = this.target;
    const { buffer, filename, contentType } = await normalizeForStorage(category, file);
    const key = [prefix, category, filename].filter(Boolean).join('/');

    await client
      .send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType,
          // Tên tệp là UUID mới mỗi lần tải nên nội dung dưới một URL không bao giờ đổi.
          CacheControl: 'public, max-age=31536000, immutable',
        }),
      )
      .catch(
        (error: { name?: string; message?: string; $metadata?: { httpStatusCode?: number } }) => {
          this.logger.error(
            `S3 upload failed (${category}, HTTP ${error.$metadata?.httpStatusCode ?? '?'}, ` +
              `${error.name ?? 'Error'}): ${error.message}`,
          );
          throw new ServiceUnavailableException(
            'Kho lưu trữ ảnh/video tạm thời không phản hồi, vui lòng thử lại sau ít phút.',
          );
        },
      );

    return { url: `${publicBaseUrl}/${key}`, path: key };
  }
}
