import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { IS_PUBLIC_KEY } from '@/shared/common/decorators/public.decorator';
import { DEFAULT_ROLE_PERMISSIONS } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';
import { ROLE_PERMISSIONS_RESOLVER } from '@/shared/common/ports/role-permissions.port';
import { FileCategory, IMAGE_CATEGORIES } from './file-category.enum';
import {
  FilesController,
  MAX_STANDARD_FILE_SIZE_BYTES,
  MAX_VIDEO_FILE_SIZE_BYTES,
} from './files.controller';
import { FileUploadPermissionGuard } from './guards/file-upload-permission.guard';
import { PublicUploadCategoryGuard } from './guards/public-upload-category.guard';
import { STORAGE_PROVIDER, StorageProvider } from './ports/storage.port';

@Injectable()
class FakeJwtAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest();
    const roleHeader = req.headers['x-test-role'] as Role | undefined;
    if (!roleHeader) {
      throw new UnauthorizedException('Unauthorized');
    }

    req.user = {
      userId: 'user-1',
      phone: '0900000000',
      role: roleHeader,
      branchId: null,
    };
    return true;
  }
}

describe('FilesController', () => {
  let app: INestApplication;
  let storageMock: jest.Mocked<StorageProvider>;

  beforeEach(async () => {
    storageMock = {
      save: jest
        .fn()
        .mockImplementation(async (category: FileCategory, file: Express.Multer.File) => ({
          url: `https://cdn.example.net/media/${category}/file.bin`,
          path: `media/${category}/file.bin`,
          mimetype: file.mimetype,
        })),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
      controllers: [FilesController],
      providers: [
        FileUploadPermissionGuard,
        PublicUploadCategoryGuard,
        { provide: APP_GUARD, useClass: FakeJwtAuthGuard },
        { provide: STORAGE_PROVIDER, useValue: storageMock },
        {
          provide: ROLE_PERMISSIONS_RESOLVER,
          useValue: {
            getPermissionsForRole: jest.fn(async (role: Role) => {
              return new Set(DEFAULT_ROLE_PERMISSIONS[role] ?? []);
            }),
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('metadata và thứ tự Guard / Interceptor', () => {
    it('gỡ hoàn toàn @Public() trên POST /files/upload và gắn @Public() trên POST /files/upload/public', () => {
      const reflector = new Reflector();

      expect(
        reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          FilesController.prototype.upload,
          FilesController,
        ]),
      ).toBeUndefined();

      expect(
        reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
          FilesController.prototype.uploadPublic,
          FilesController,
        ]),
      ).toBe(true);
    });

    it('gắn đúng bộ Guard (ThrottlerGuard + guard chuyên biệt) ở cấp method, không lặp ở cấp class', () => {
      const classGuards = Reflect.getMetadata('__guards__', FilesController) ?? [];
      const uploadGuards =
        Reflect.getMetadata('__guards__', FilesController.prototype.upload) ?? [];
      const publicGuards =
        Reflect.getMetadata('__guards__', FilesController.prototype.uploadPublic) ?? [];
      const uploadInterceptors =
        Reflect.getMetadata('__interceptors__', FilesController.prototype.upload) ?? [];
      const publicInterceptors =
        Reflect.getMetadata('__interceptors__', FilesController.prototype.uploadPublic) ?? [];

      expect(classGuards).toHaveLength(0);
      expect(uploadGuards).toEqual([ThrottlerGuard, FileUploadPermissionGuard]);
      expect(publicGuards).toEqual([ThrottlerGuard, PublicUploadCategoryGuard]);
      expect(uploadInterceptors.length).toBeGreaterThan(0);
      expect(publicInterceptors.length).toBeGreaterThan(0);
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', FilesController.prototype.upload)).toBe(
        30,
      );
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', FilesController.prototype.upload)).toBe(
        60_000,
      );
      expect(
        Reflect.getMetadata('THROTTLER:LIMITdefault', FilesController.prototype.uploadPublic),
      ).toBe(10);
      expect(
        Reflect.getMetadata('THROTTLER:TTLdefault', FilesController.prototype.uploadPublic),
      ).toBe(60_000);
    });

    it('chạy Guard (401/403/400) TRƯỚC FileInterceptor — từ chối ngay cả khi không gửi tệp hoặc multipart hỏng', async () => {
      // Nếu FileInterceptor chạy trước, body multipart hỏng sẽ làm Multer trả 400/500 trước Guard.
      await request(app.getHttpServer())
        .post('/files/upload?category=lab-results')
        .set('Content-Type', 'multipart/form-data; boundary=broken-boundary')
        .send('not-valid-multipart-payload')
        .expect(401);

      await request(app.getHttpServer())
        .post('/files/upload?category=lab-results')
        .set('x-test-role', Role.PET_OWNER)
        .set('Content-Type', 'multipart/form-data; boundary=broken-boundary')
        .send('not-valid-multipart-payload')
        .expect(403);

      await request(app.getHttpServer())
        .post('/files/upload/public?category=lab-results')
        .set('Content-Type', 'multipart/form-data; boundary=broken-boundary')
        .send('not-valid-multipart-payload')
        .expect(403);

      const invalidCatRes = await request(app.getHttpServer())
        .post('/files/upload?category=not-exists')
        .set('x-test-role', Role.ADMIN)
        .expect(400);
      expect(invalidCatRes.body.message).toMatch(/Danh mục tệp không hợp lệ/);

      expect(storageMock.save).not.toHaveBeenCalled();
    });
  });

  describe('POST /files/upload (JWT + RBAC cho đủ 10 danh mục)', () => {
    it.each(Object.values(FileCategory))(
      'trả 401 khi chưa đăng nhập trên danh mục %s',
      async (category) => {
        await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .attach('file', Buffer.from('fake-jpeg'), {
            filename: 'test.jpg',
            contentType: 'image/jpeg',
          })
          .expect(401);

        expect(storageMock.save).not.toHaveBeenCalled();
      },
    );

    const authorizedMatrix: Array<{
      category: FileCategory;
      role: Role;
      filename: string;
      contentType: string;
    }> = [
      {
        category: FileCategory.SYMPTOM_PHOTO,
        role: Role.PET_OWNER,
        filename: 'a.jpg',
        contentType: 'image/jpeg',
      },
      {
        category: FileCategory.SYMPTOM_VIDEO,
        role: Role.PET_OWNER,
        filename: 'a.mp4',
        contentType: 'video/mp4',
      },
      {
        category: FileCategory.USER_AVATAR,
        role: Role.PET_OWNER,
        filename: 'a.png',
        contentType: 'image/png',
      },
      {
        category: FileCategory.CHAT_IMAGE,
        role: Role.STAFF,
        filename: 'a.webp',
        contentType: 'image/webp',
      },
      {
        category: FileCategory.PET_AVATAR,
        role: Role.PET_OWNER,
        filename: 'pet.jpg',
        contentType: 'image/jpeg',
      },
      {
        category: FileCategory.DOCTOR_AVATAR,
        role: Role.MANAGER,
        filename: 'doc.jpg',
        contentType: 'image/jpeg',
      },
      {
        category: FileCategory.EMPLOYEE_AVATAR,
        role: Role.ADMIN,
        filename: 'emp.png',
        contentType: 'image/png',
      },
      {
        category: FileCategory.CATALOG_IMAGE,
        role: Role.PHARMACIST,
        filename: 'cat.webp',
        contentType: 'image/webp',
      },
      {
        category: FileCategory.BRANCH_IMAGE,
        role: Role.ADMIN,
        filename: 'branch.webp',
        contentType: 'image/webp',
      },
      {
        category: FileCategory.EXAM_ATTACHMENT,
        role: Role.DOCTOR,
        filename: 'exam.pdf',
        contentType: 'application/pdf',
      },
      {
        category: FileCategory.LAB_RESULT,
        role: Role.DOCTOR,
        filename: 'lab.pdf',
        contentType: 'application/pdf',
      },
    ];

    it.each(authorizedMatrix)(
      'trả 201 khi role $role tải tệp hợp lệ lên $category',
      async ({ category, role, filename, contentType }) => {
        await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', role)
          .attach('file', Buffer.from('valid-payload'), { filename, contentType })
          .expect(201);

        expect(storageMock.save).toHaveBeenCalledWith(
          category,
          expect.objectContaining({ mimetype: contentType }),
        );
      },
    );

    const forbiddenMatrix: Array<{ category: FileCategory; role: Role }> = [
      { category: FileCategory.PET_AVATAR, role: Role.STAFF },
      { category: FileCategory.DOCTOR_AVATAR, role: Role.DOCTOR },
      { category: FileCategory.EMPLOYEE_AVATAR, role: Role.RECEPTIONIST },
      { category: FileCategory.CATALOG_IMAGE, role: Role.STAFF },
      { category: FileCategory.BRANCH_IMAGE, role: Role.RECEPTIONIST },
      { category: FileCategory.EXAM_ATTACHMENT, role: Role.RECEPTIONIST },
      { category: FileCategory.LAB_RESULT, role: Role.PET_OWNER },
      { category: FileCategory.LAB_RESULT, role: Role.STAFF },
    ];

    it.each(forbiddenMatrix)(
      'trả 403 tiếng Việt khi role $role không đủ quyền trên $category',
      async ({ category, role }) => {
        const res = await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', role)
          .attach('file', Buffer.from('payload'), {
            filename: 'test.jpg',
            contentType: 'image/jpeg',
          })
          .expect(403);

        expect(res.body.message).toMatch(/Bạn không có quyền tải tệp lên danh mục này/);
        expect(storageMock.save).not.toHaveBeenCalled();
      },
    );
  });

  describe('POST /files/upload/public (whitelist ẩn danh)', () => {
    it('trả 201 không cần JWT cho symptom-photos (ảnh) và symptom-videos (video)', async () => {
      await request(app.getHttpServer())
        .post('/files/upload/public?category=symptom-photos')
        .attach('file', Buffer.from('jpg-data'), {
          filename: 'symptom.jpg',
          contentType: 'image/jpeg',
        })
        .expect(201);

      await request(app.getHttpServer())
        .post('/files/upload/public?category=symptom-videos')
        .attach('file', Buffer.from('mp4-data'), {
          filename: 'symptom.mp4',
          contentType: 'video/mp4',
        })
        .expect(201);

      expect(storageMock.save).toHaveBeenCalledTimes(2);
    });

    it.each([
      FileCategory.PET_AVATAR,
      FileCategory.DOCTOR_AVATAR,
      FileCategory.USER_AVATAR,
      FileCategory.EMPLOYEE_AVATAR,
      FileCategory.CATALOG_IMAGE,
      FileCategory.BRANCH_IMAGE,
      FileCategory.EXAM_ATTACHMENT,
      FileCategory.LAB_RESULT,
      FileCategory.CHAT_IMAGE,
    ])('trả 403 tiếng Việt trên /files/upload/public cho danh mục nội bộ %s', async (category) => {
      const res = await request(app.getHttpServer())
        .post(`/files/upload/public?category=${category}`)
        .attach('file', Buffer.from('jpg-data'), {
          filename: 'a.jpg',
          contentType: 'image/jpeg',
        })
        .expect(403);

      expect(res.body.message).toMatch(/Danh mục tệp này yêu cầu đăng nhập/);
      expect(storageMock.save).not.toHaveBeenCalled();
    });

    it('trả 400 tiếng Việt khi thiếu hoặc sai category trên /files/upload/public', async () => {
      const res = await request(app.getHttpServer()).post('/files/upload/public').expect(400);
      expect(res.body.message).toMatch(/Danh mục tệp không hợp lệ/);
    });
  });

  describe('Siết MIME theo danh mục & Việt hóa thông báo lỗi', () => {
    it.each(IMAGE_CATEGORIES)(
      'chặn application/pdf và video/mp4 ở danh mục ảnh %s (400 tiếng Việt)',
      async (category) => {
        const pdfRes = await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', Role.ADMIN)
          .attach('file', Buffer.from('%PDF-1.4'), {
            filename: 'doc.pdf',
            contentType: 'application/pdf',
          })
          .expect(400);
        expect(pdfRes.body.message).toMatch(/chỉ chấp nhận tệp ảnh/);

        const videoRes = await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', Role.ADMIN)
          .attach('file', Buffer.from('mp4'), {
            filename: 'clip.mp4',
            contentType: 'video/mp4',
          })
          .expect(400);
        expect(videoRes.body.message).toMatch(/chỉ chấp nhận tệp ảnh/);
      },
    );

    it('chặn application/pdf trên /files/upload/public?category=symptom-photos', async () => {
      const res = await request(app.getHttpServer())
        .post('/files/upload/public?category=symptom-photos')
        .attach('file', Buffer.from('%PDF-1.4'), {
          filename: 'doc.pdf',
          contentType: 'application/pdf',
        })
        .expect(400);

      expect(res.body.message).toMatch(/chỉ chấp nhận tệp ảnh/);
      expect(storageMock.save).not.toHaveBeenCalled();
    });

    it.each([FileCategory.LAB_RESULT, FileCategory.EXAM_ATTACHMENT])(
      'cho phép application/pdf và ảnh ở %s, nhưng chặn video/mp4',
      async (category) => {
        await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', Role.DOCTOR)
          .attach('file', Buffer.from('%PDF-1.4'), {
            filename: 'ket-qua.pdf',
            contentType: 'application/pdf',
          })
          .expect(201);

        await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', Role.DOCTOR)
          .attach('file', Buffer.from('png'), {
            filename: 'anh.png',
            contentType: 'image/png',
          })
          .expect(201);

        const videoRes = await request(app.getHttpServer())
          .post(`/files/upload?category=${category}`)
          .set('x-test-role', Role.DOCTOR)
          .attach('file', Buffer.from('mp4'), {
            filename: 'clip.mp4',
            contentType: 'video/mp4',
          })
          .expect(400);
        expect(videoRes.body.message).toMatch(/chỉ chấp nhận ảnh.*hoặc tệp PDF/);
      },
    );

    it('chặn ảnh và PDF ở danh mục symptom-videos (400 tiếng Việt)', async () => {
      const imgRes = await request(app.getHttpServer())
        .post('/files/upload/public?category=symptom-videos')
        .attach('file', Buffer.from('jpg'), {
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        })
        .expect(400);
      expect(imgRes.body.message).toMatch(/Danh mục video triệu chứng chỉ chấp nhận tệp video/);

      const pdfRes = await request(app.getHttpServer())
        .post('/files/upload?category=symptom-videos')
        .set('x-test-role', Role.PET_OWNER)
        .attach('file', Buffer.from('%PDF-1.4'), {
          filename: 'a.pdf',
          contentType: 'application/pdf',
        })
        .expect(400);
      expect(pdfRes.body.message).toMatch(/Danh mục video triệu chứng chỉ chấp nhận tệp video/);
    });

    it('trả 400 tiếng Việt khi không đính kèm tệp', async () => {
      const res = await request(app.getHttpServer())
        .post('/files/upload?category=symptom-photos')
        .set('x-test-role', Role.PET_OWNER)
        .expect(400);

      expect(res.body.message).toBe('Không có tệp nào được tải lên');
    });

    it('kiểm tra giới hạn dung lượng 8 MB cho ảnh/tài liệu và 100 MB cho video với thông báo tiếng Việt', async () => {
      const controller = new FilesController(storageMock);

      const oversizedImage = {
        mimetype: 'image/jpeg',
        size: MAX_STANDARD_FILE_SIZE_BYTES + 1,
        originalname: 'big.jpg',
        buffer: Buffer.alloc(0),
      } as Express.Multer.File;
      await expect(controller.upload(FileCategory.SYMPTOM_PHOTO, oversizedImage)).rejects.toThrow(
        new BadRequestException('Kích thước tệp vượt quá giới hạn 8 MB'),
      );

      const oversizedPdf = {
        mimetype: 'application/pdf',
        size: MAX_STANDARD_FILE_SIZE_BYTES + 1,
        originalname: 'big.pdf',
        buffer: Buffer.alloc(0),
      } as Express.Multer.File;
      await expect(controller.upload(FileCategory.LAB_RESULT, oversizedPdf)).rejects.toThrow(
        new BadRequestException('Kích thước tệp vượt quá giới hạn 8 MB'),
      );

      const validVideo = {
        mimetype: 'video/mp4',
        size: 50 * 1024 * 1024,
        originalname: 'ok.mp4',
        buffer: Buffer.alloc(0),
      } as Express.Multer.File;
      await expect(
        controller.uploadPublic(FileCategory.SYMPTOM_VIDEO, validVideo),
      ).resolves.toBeDefined();

      const oversizedVideo = {
        mimetype: 'video/mp4',
        size: MAX_VIDEO_FILE_SIZE_BYTES + 1,
        originalname: 'too-big.mp4',
        buffer: Buffer.alloc(0),
      } as Express.Multer.File;
      await expect(
        controller.uploadPublic(FileCategory.SYMPTOM_VIDEO, oversizedVideo),
      ).rejects.toThrow(new BadRequestException('Kích thước tệp vượt quá giới hạn 100 MB'));
    });
  });
});
