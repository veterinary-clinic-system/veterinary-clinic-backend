import { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentBookedNotification1808000000000 implements MigrationInterface {
  name = 'AppointmentBookedNotification1808000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TYPE "notifications_type_enum" ADD VALUE IF NOT EXISTS 'APPOINTMENT_BOOKED'
    `);
  }

  public async down(): Promise<void> {
    // PostgreSQL không hỗ trợ xoá một giá trị khỏi enum một cách an toàn.
  }
}
