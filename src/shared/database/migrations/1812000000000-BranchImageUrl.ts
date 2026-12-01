import { MigrationInterface, QueryRunner } from 'typeorm';

export class BranchImageUrl1812000000000 implements MigrationInterface {
  name = 'BranchImageUrl1812000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "branches"
      ADD COLUMN IF NOT EXISTS "image_url" text NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "branches"
      DROP COLUMN IF EXISTS "image_url"
    `);
  }
}
