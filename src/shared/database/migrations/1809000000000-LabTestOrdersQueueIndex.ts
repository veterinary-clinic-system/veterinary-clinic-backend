import { MigrationInterface, QueryRunner } from 'typeorm';

export class LabTestOrdersQueueIndex1809000000000 implements MigrationInterface {
  name = 'LabTestOrdersQueueIndex1809000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_lab_test_orders_status_created"
      ON "lab_test_orders" ("status", "created_at" ASC)
      WHERE "deleted_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_lab_test_orders_status_created"`);
  }
}
