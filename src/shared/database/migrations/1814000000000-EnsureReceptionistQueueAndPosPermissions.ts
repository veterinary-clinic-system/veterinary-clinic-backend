import { MigrationInterface, QueryRunner } from 'typeorm';

const RECEPTIONIST_REQUIRED_PERMISSIONS = [
  'QUEUE_VIEW',
  'QUEUE_MANAGE',
  'POS_SELL',
  'INVOICE_VIEW',
  'INVOICE_CREATE',
  'PAYMENT_CREATE',
  'CUSTOMER_VIEW',
  'CUSTOMER_CREATE',
  'CUSTOMER_UPDATE',
  'PET_VIEW',
  'PET_CREATE',
  'PET_UPDATE',
  'APPOINTMENT_VIEW',
  'APPOINTMENT_CREATE',
  'APPOINTMENT_UPDATE',
  'APPOINTMENT_CANCEL',
] as const;

export class EnsureReceptionistQueueAndPosPermissions1814000000000 implements MigrationInterface {
  name = 'EnsureReceptionistQueueAndPosPermissions1814000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const values = RECEPTIONIST_REQUIRED_PERMISSIONS.map(
      (permission) => `('RECEPTIONIST', '${permission}')`,
    ).join(',\n        ');

    await queryRunner.query(`
      INSERT INTO "role_permissions" ("role", "permission")
      VALUES
        ${values}
      ON CONFLICT ("role", "permission") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Migration bổ sung idempotent các quyền mặc định của Lễ tân; giữ nguyên khi rollback để tránh xóa quyền đã có từ trước.
    void queryRunner;
  }
}
