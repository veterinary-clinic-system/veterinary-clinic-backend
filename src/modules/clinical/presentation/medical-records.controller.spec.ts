import { Body, Controller, INestApplication, Post, ValidationPipe } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import request from 'supertest';
import { MedicalRecordsService } from '@/modules/clinical/application/medical-records.service';
import { AllExceptionsFilter } from '@/shared/common/filters/all-exceptions.filter';
import { formatValidationErrors } from '@/shared/common/validation/validation-error.formatter';
import { MedicalRecordsController } from './medical-records.controller';

class LooseEchoDto {
  @IsString()
  message: string;
}

@Controller('non-strict-echo')
class NonStrictEchoController {
  @Post()
  echo(@Body() dto: LooseEchoDto) {
    return dto;
  }
}

describe('MedicalRecordsController - scoped forbidNonWhitelisted (BUG-16b)', () => {
  let app: INestApplication;
  let medicalRecordsService: {
    openForAppointment: jest.Mock;
    update: jest.Mock;
  };

  const RECORD_ID = '11111111-1111-4111-8111-111111111111';
  const APPOINTMENT_ID = '22222222-2222-4222-8222-222222222222';

  beforeEach(async () => {
    medicalRecordsService = {
      openForAppointment: jest.fn().mockResolvedValue({ id: RECORD_ID }),
      update: jest.fn().mockResolvedValue({ id: RECORD_ID }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [MedicalRecordsController, NonStrictEchoController],
      providers: [
        { provide: MedicalRecordsService, useValue: medicalRecordsService },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    // Khớp nguyên cấu hình global ValidationPipe của src/main.ts (KHÔNG bật forbidNonWhitelisted toàn cục).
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

  it('POST /medical-records trả 400 khi gửi thêm trường không thuộc DTO (ví dụ status)', async () => {
    const res = await request(app.getHttpServer()).post('/medical-records').send({
      appointmentId: APPOINTMENT_ID,
      visitReason: 'Khám định kỳ',
      status: 'COMPLETED',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.message).toEqual(['Dữ liệu gửi lên có trường không hợp lệ.']);
    expect(medicalRecordsService.openForAppointment).not.toHaveBeenCalled();
  });

  it('PATCH /medical-records/:id trả 400 khi gửi thêm trường không thuộc DTO (ví dụ status, completedAt)', async () => {
    const res = await request(app.getHttpServer()).patch(`/medical-records/${RECORD_ID}`).send({
      notes: 'Ghi chú mới',
      status: 'COMPLETED',
      completedAt: '2026-10-15T00:00:00.000Z',
    });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.message).toEqual([
      'Dữ liệu gửi lên có trường không hợp lệ.',
      'Dữ liệu gửi lên có trường không hợp lệ.',
    ]);
    expect(medicalRecordsService.update).not.toHaveBeenCalled();
  });

  it('POST /medical-records và PATCH /medical-records/:id vẫn chấp nhận payload hợp lệ', async () => {
    const postRes = await request(app.getHttpServer()).post('/medical-records').send({
      appointmentId: APPOINTMENT_ID,
      visitReason: 'Khám tổng quát',
      notes: 'Bé ăn ngủ bình thường',
    });
    expect(postRes.status).toBe(201);
    expect(medicalRecordsService.openForAppointment).toHaveBeenCalledTimes(1);

    const patchRes = await request(app.getHttpServer())
      .patch(`/medical-records/${RECORD_ID}`)
      .send({
        generalCondition: 'Ổn định',
        notes: 'Cập nhật lâm sàng',
      });
    expect(patchRes.status).toBe(200);
    expect(medicalRecordsService.update).toHaveBeenCalledWith(
      RECORD_ID,
      expect.objectContaining({
        generalCondition: 'Ổn định',
        notes: 'Cập nhật lâm sàng',
      }),
    );
  });

  it('endpoint khác KHÔNG bị ảnh hưởng: vẫn cắt trường thừa (whitelist) thay vì ném 400', async () => {
    const res = await request(app.getHttpServer()).post('/non-strict-echo').send({
      message: 'Xin chào',
      legacyExtraField: 'kept-compatible',
    });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ message: 'Xin chào' });
  });
});
