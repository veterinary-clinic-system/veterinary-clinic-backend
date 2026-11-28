import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateExaminationDto } from './create-examination.dto';
import { UpdateExaminationDto } from './update-examination.dto';
import { MedicalRecordsVitalsCheck1810000000000 } from '@/shared/database/migrations/1810000000000-MedicalRecordsVitalsCheck';

const VALID_APPOINTMENT_ID = '11111111-1111-4111-8111-111111111111';

describe('Examination vitals validation (BUG-06)', () => {
  describe('CreateExaminationDto', () => {
    it('accepts omitted optional vitals', async () => {
      const dto = plainToInstance(CreateExaminationDto, {
        appointmentId: VALID_APPOINTMENT_ID,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
    });

    it('rejects heartRateBpm below 20 with Vietnamese message', async () => {
      for (const heartRateBpm of [0, 10, 19]) {
        const dto = plainToInstance(CreateExaminationDto, {
          appointmentId: VALID_APPOINTMENT_ID,
          heartRateBpm,
        });

        const errors = await validate(dto);
        const hrError = errors.find((error) => error.property === 'heartRateBpm');
        expect(hrError?.constraints?.min).toBe('Nhịp tim phải từ 20 nhịp/phút trở lên');
      }
    });

    it('accepts boundary values for all four vitals', async () => {
      const minDto = plainToInstance(CreateExaminationDto, {
        appointmentId: VALID_APPOINTMENT_ID,
        temperatureCelsius: 30,
        weightKg: 0.05,
        heartRateBpm: 20,
        respiratoryRateBpm: 5,
      });
      const maxDto = plainToInstance(CreateExaminationDto, {
        appointmentId: VALID_APPOINTMENT_ID,
        temperatureCelsius: 45,
        weightKg: 200,
        heartRateBpm: 400,
        respiratoryRateBpm: 200,
      });

      await expect(validate(minDto)).resolves.toHaveLength(0);
      await expect(validate(maxDto)).resolves.toHaveLength(0);
    });

    it('rejects out-of-range values for temperatureCelsius, weightKg, heartRateBpm, and respiratoryRateBpm', async () => {
      const lowDto = plainToInstance(CreateExaminationDto, {
        appointmentId: VALID_APPOINTMENT_ID,
        temperatureCelsius: 29.9,
        weightKg: 0.04,
        heartRateBpm: 19,
        respiratoryRateBpm: 4,
      });
      const highDto = plainToInstance(CreateExaminationDto, {
        appointmentId: VALID_APPOINTMENT_ID,
        temperatureCelsius: 45.1,
        weightKg: 200.01,
        heartRateBpm: 401,
        respiratoryRateBpm: 201,
      });

      const lowErrors = await validate(lowDto);
      const highErrors = await validate(highDto);

      expect(lowErrors.map((e) => e.property).sort()).toEqual([
        'heartRateBpm',
        'respiratoryRateBpm',
        'temperatureCelsius',
        'weightKg',
      ]);
      expect(highErrors.map((e) => e.property).sort()).toEqual([
        'heartRateBpm',
        'respiratoryRateBpm',
        'temperatureCelsius',
        'weightKg',
      ]);
    });
  });

  describe('UpdateExaminationDto', () => {
    it('rejects heartRateBpm below 20 and accepts 20..400', async () => {
      const invalidDto = plainToInstance(UpdateExaminationDto, { heartRateBpm: 15 });
      const errors = await validate(invalidDto);
      const hrError = errors.find((error) => error.property === 'heartRateBpm');
      expect(hrError?.constraints?.min).toBe('Nhịp tim phải từ 20 nhịp/phút trở lên');

      const validDto = plainToInstance(UpdateExaminationDto, { heartRateBpm: 20 });
      await expect(validate(validDto)).resolves.toHaveLength(0);
    });
  });

  describe('MedicalRecordsVitalsCheck1810000000000 migration', () => {
    it('adds four idempotent NOT VALID check constraints on examinations in up() and drops them in down()', async () => {
      const migration = new MedicalRecordsVitalsCheck1810000000000();
      const query = jest.fn().mockResolvedValue(undefined);
      const queryRunner = { query } as never;

      await migration.up(queryRunner);
      expect(query).toHaveBeenCalledTimes(4);

      const upSql = query.mock.calls.map(([sql]) => String(sql)).join('\n');
      expect(upSql).toContain('pg_constraint');
      expect(upSql).toContain('ALTER TABLE "examinations"');
      expect(upSql).toContain('chk_examinations_temperature_celsius');
      expect(upSql).toContain(
        'CHECK ("temperature_celsius" IS NULL OR ("temperature_celsius" BETWEEN 30 AND 45)) NOT VALID',
      );
      expect(upSql).toContain('chk_examinations_weight_kg');
      expect(upSql).toContain(
        'CHECK ("weight_kg" IS NULL OR ("weight_kg" BETWEEN 0.05 AND 200)) NOT VALID',
      );
      expect(upSql).toContain('chk_examinations_heart_rate_bpm');
      expect(upSql).toContain(
        'CHECK ("heart_rate_bpm" IS NULL OR ("heart_rate_bpm" BETWEEN 20 AND 400)) NOT VALID',
      );
      expect(upSql).toContain('chk_examinations_respiratory_rate_bpm');
      expect(upSql).toContain(
        'CHECK ("respiratory_rate_bpm" IS NULL OR ("respiratory_rate_bpm" BETWEEN 5 AND 200)) NOT VALID',
      );

      query.mockClear();
      await migration.down(queryRunner);
      expect(query).toHaveBeenCalledTimes(4);

      const downSql = query.mock.calls.map(([sql]) => String(sql)).join('\n');
      expect(downSql).toContain('DROP CONSTRAINT IF EXISTS "chk_examinations_temperature_celsius"');
      expect(downSql).toContain('DROP CONSTRAINT IF EXISTS "chk_examinations_weight_kg"');
      expect(downSql).toContain('DROP CONSTRAINT IF EXISTS "chk_examinations_heart_rate_bpm"');
      expect(downSql).toContain(
        'DROP CONSTRAINT IF EXISTS "chk_examinations_respiratory_rate_bpm"',
      );
    });
  });
});
