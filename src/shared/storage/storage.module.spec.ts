import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { ROLE_PERMISSIONS_RESOLVER } from '@/shared/common/ports/role-permissions.port';
import filesConfig from '@/shared/config/files.config';
import { S3StorageAdapter } from './adapters/s3-storage.adapter';
import { FileUploadPermissionGuard } from './guards/file-upload-permission.guard';
import { PublicUploadCategoryGuard } from './guards/public-upload-category.guard';
import { STORAGE_PROVIDER } from './ports/storage.port';
import { StorageModule } from './storage.module';

const STORAGE_ENV = [
  'S3_BUCKET',
  'S3_REGION',
  'S3_ENDPOINT',
  'S3_FORCE_PATH_STYLE',
  'S3_PUBLIC_BASE_URL',
];

@Global()
@Module({
  providers: [
    {
      provide: ROLE_PERMISSIONS_RESOLVER,
      useValue: { getPermissionsForRole: jest.fn().mockResolvedValue(new Set()) },
    },
  ],
  exports: [ROLE_PERMISSIONS_RESOLVER],
})
class MockPermissionsModule {}

async function compileStorageModule(env: Record<string, string>) {
  const saved = Object.fromEntries(STORAGE_ENV.map((key) => [key, process.env[key]]));
  STORAGE_ENV.forEach((key) => delete process.env[key]);
  Object.assign(process.env, env);
  try {
    return await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [filesConfig] }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
        MockPermissionsModule,
        StorageModule,
      ],
    }).compile();
  } finally {
    STORAGE_ENV.forEach((key) =>
      saved[key] === undefined ? delete process.env[key] : (process.env[key] = saved[key]),
    );
  }
}

describe('StorageModule', () => {
  it('always provides the S3 adapter and upload guards', async () => {
    const moduleRef = await compileStorageModule({
      S3_BUCKET: 'vetcare-media',
      S3_REGION: 'ap-southeast-1',
      S3_PUBLIC_BASE_URL: 'https://cdn.example.net',
    });
    expect(moduleRef.get(STORAGE_PROVIDER)).toBeInstanceOf(S3StorageAdapter);
    expect(moduleRef.get(FileUploadPermissionGuard)).toBeInstanceOf(FileUploadPermissionGuard);
    expect(moduleRef.get(PublicUploadCategoryGuard)).toBeInstanceOf(PublicUploadCategoryGuard);
  });

  it('still boots when S3 is not configured', async () => {
    const moduleRef = await compileStorageModule({});
    expect(moduleRef.get(STORAGE_PROVIDER)).toBeInstanceOf(S3StorageAdapter);
  });
});
