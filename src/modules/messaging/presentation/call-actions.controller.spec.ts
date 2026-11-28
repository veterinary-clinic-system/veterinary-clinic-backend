import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { CallsService } from '@/modules/messaging/application';
import { AllExceptionsFilter } from '@/shared/common/filters/all-exceptions.filter';
import { formatValidationErrors } from '@/shared/common/validation/validation-error.formatter';
import { CallActionsController } from './call-actions.controller';

describe('CallActionsController (BUG-16a)', () => {
  let app: INestApplication;
  let callsService: { rejectWithToken: jest.Mock };
  const CALL_ID = '11111111-1111-4111-8111-111111111111';
  const VALID_TOKEN = 'a'.repeat(64);

  beforeEach(async () => {
    callsService = {
      rejectWithToken: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 100 }] })],
      controllers: [CallActionsController],
      providers: [
        { provide: CallsService, useValue: callsService },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        exceptionFactory: formatValidationErrors,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('gắn ThrottlerGuard ở cấp method decline', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      CallActionsController.prototype.decline,
    ) as unknown[];
    expect(guards).toContain(ThrottlerGuard);
  });

  it('chặn token không đúng định dạng 64 ký tự hex bằng HTTP 400 tiếng Việt', async () => {
    const res = await request(app.getHttpServer())
      .post(`/messaging/calls/${CALL_ID}/decline`)
      .send({ token: 'not-a-valid-hex-token' });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.message).toEqual(['Mã từ chối cuộc gọi không đúng định dạng']);
    expect(callsService.rejectWithToken).not.toHaveBeenCalled();
  });

  it('chấp nhận token 64 hex hợp lệ (204) và giới hạn tốc độ 10 req/phút (request thứ 11 trả 429)', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await request(app.getHttpServer())
        .post(`/messaging/calls/${CALL_ID}/decline`)
        .send({ token: VALID_TOKEN });
      expect(res.status).toBe(204);
    }

    const throttled = await request(app.getHttpServer())
      .post(`/messaging/calls/${CALL_ID}/decline`)
      .send({ token: VALID_TOKEN });

    expect(throttled.status).toBe(429);
    expect(throttled.body.code).toBe('RATE_LIMITED');
    expect(throttled.body.message).toBe('Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.');
    expect(callsService.rejectWithToken).toHaveBeenCalledTimes(10);
  });
});
