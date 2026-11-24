import { MigrationInterface, QueryRunner } from 'typeorm';

export class ReceptionistPosSellPermission1807000000000 implements MigrationInterface {
  name = 'ReceptionistPosSellPermission1807000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission")
      VALUES ('RECEPTIONIST', 'POS_SELL')
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "role_permissions"
      WHERE "role" = 'RECEPTIONIST' AND "permission" = 'POS_SELL'
    `);
  }
}
