import { MigrationInterface, QueryRunner } from 'typeorm';

export class MedicalRecordsVitalsCheck1810000000000 implements MigrationInterface {
  name = 'MedicalRecordsVitalsCheck1810000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_examinations_temperature_celsius'
        ) THEN
          ALTER TABLE "examinations"
          ADD CONSTRAINT "chk_examinations_temperature_celsius"
          CHECK ("temperature_celsius" IS NULL OR ("temperature_celsius" BETWEEN 30 AND 45)) NOT VALID;
        END IF;
      END $$
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_examinations_weight_kg'
        ) THEN
          ALTER TABLE "examinations"
          ADD CONSTRAINT "chk_examinations_weight_kg"
          CHECK ("weight_kg" IS NULL OR ("weight_kg" BETWEEN 0.05 AND 200)) NOT VALID;
        END IF;
      END $$
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_examinations_heart_rate_bpm'
        ) THEN
          ALTER TABLE "examinations"
          ADD CONSTRAINT "chk_examinations_heart_rate_bpm"
          CHECK ("heart_rate_bpm" IS NULL OR ("heart_rate_bpm" BETWEEN 20 AND 400)) NOT VALID;
        END IF;
      END $$
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_examinations_respiratory_rate_bpm'
        ) THEN
          ALTER TABLE "examinations"
          ADD CONSTRAINT "chk_examinations_respiratory_rate_bpm"
          CHECK ("respiratory_rate_bpm" IS NULL OR ("respiratory_rate_bpm" BETWEEN 5 AND 200)) NOT VALID;
        END IF;
      END $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "examinations" DROP CONSTRAINT IF EXISTS "chk_examinations_respiratory_rate_bpm"`,
    );
    await queryRunner.query(
      `ALTER TABLE "examinations" DROP CONSTRAINT IF EXISTS "chk_examinations_heart_rate_bpm"`,
    );
    await queryRunner.query(
      `ALTER TABLE "examinations" DROP CONSTRAINT IF EXISTS "chk_examinations_weight_kg"`,
    );
    await queryRunner.query(
      `ALTER TABLE "examinations" DROP CONSTRAINT IF EXISTS "chk_examinations_temperature_celsius"`,
    );
  }
}
