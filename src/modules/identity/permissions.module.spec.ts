import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { PermissionsService } from '@/modules/identity/application/permissions.service';
import { RolePermission } from '@/modules/identity/domain/entities/role-permission.entity';
import { PermissionsModule } from '@/modules/identity/permissions.module';
import { ROLE_PERMISSIONS_RESOLVER } from '@/shared/common/ports/role-permissions.port';
import filesConfig from '@/shared/config/files.config';
import { REDIS_CLIENT } from '@/shared/redis/redis.constants';
import { FileUploadPermissionGuard } from '@/shared/storage/guards/file-upload-permission.guard';
import { StorageModule } from '@/shared/storage/storage.module';

@Global()
@Module({
  providers: [
    { provide: DataSource, useValue: { transaction: jest.fn(), getRepository: jest.fn() } },
    {
      provide: REDIS_CLIENT,
      useValue: { get: jest.fn().mockResolvedValue(null), set: jest.fn(), del: jest.fn() },
    },
  ],
  exports: [DataSource, REDIS_CLIENT],
})
class MockInfraModule {}

describe('PermissionsModule + StorageModule DI wiring', () => {
  it('cung cấp ROLE_PERMISSIONS_RESOLVER trỏ về PermissionsService cho FileUploadPermissionGuard trong StorageModule', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [filesConfig] }),
        ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }]),
        MockInfraModule,
        PermissionsModule,
        StorageModule,
      ],
    })
      .overrideProvider(getRepositoryToken(RolePermission))
      .useValue({ find: jest.fn().mockResolvedValue([]) })
      .compile();

    const service = moduleRef.get(PermissionsService);
    const resolver = moduleRef.get(ROLE_PERMISSIONS_RESOLVER);
    const guard = moduleRef.get(FileUploadPermissionGuard);

    expect(resolver).toBe(service);
    expect(guard).toBeInstanceOf(FileUploadPermissionGuard);
    await moduleRef.close();
  });
});
