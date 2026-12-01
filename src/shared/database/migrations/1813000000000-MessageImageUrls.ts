import { MigrationInterface, QueryRunner } from 'typeorm';

export class MessageImageUrls1813000000000 implements MigrationInterface {
  name = 'MessageImageUrls1813000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "messages"
      ADD COLUMN IF NOT EXISTS "image_urls" text[] NOT NULL DEFAULT '{}'
    `);

    await queryRunner.query(`
      UPDATE "messages"
      SET "image_urls" = ARRAY["image_url"]
      WHERE "image_url" IS NOT NULL
        AND cardinality("image_urls") = 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "messages"
      DROP COLUMN IF EXISTS "image_urls"
    `);
  }
}
