import { MigrationInterface, QueryRunner } from 'typeorm';

export class EmergencyRedOverbookAndNotification1811000000000 implements MigrationInterface {
  name = 'EmergencyRedOverbookAndNotification1811000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TYPE "staff_notifications_type_enum" ADD VALUE IF NOT EXISTS 'EMERGENCY_RED'
    `);

    await queryRunner.query(`
      ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointment_no_overlap"
    `);

    await queryRunner.query(`
      ALTER TABLE "appointments"
      ADD CONSTRAINT "appointment_no_overlap"
      EXCLUDE USING gist (
        "doctor_id" WITH =,
        tstzrange("start_at", "end_at", '[)') WITH &&
      )
      WHERE ("status" NOT IN ('CANCELLED', 'NO_SHOW') AND "deleted_at" IS NULL AND ("priority_color" IS NULL OR "priority_color" <> 'RED'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "appointments" DROP CONSTRAINT IF EXISTS "appointment_no_overlap"
    `);

    await queryRunner.query(`
      ALTER TABLE "appointments"
      ADD CONSTRAINT "appointment_no_overlap"
      EXCLUDE USING gist (
        "doctor_id" WITH =,
        tstzrange("start_at", "end_at", '[)') WITH &&
      )
      WHERE ("status" NOT IN ('CANCELLED', 'NO_SHOW') AND "deleted_at" IS NULL)
    `);
    // PostgreSQL không hỗ trợ xoá một giá trị khỏi enum một cách an toàn.
  }
}
