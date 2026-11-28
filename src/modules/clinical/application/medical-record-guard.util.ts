import { ConflictException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { MedicalRecord } from '@/modules/clinical/domain/entities/medical-record.entity';
import { MedicalRecordStatus } from '@/shared/common/enums/medical-record-status.enum';

export const COMPLETED_MEDICAL_RECORD_MESSAGE =
  'Hồ sơ bệnh án đã hoàn tất nên không thể chỉnh sửa. ' +
  'Mọi thay đổi sau khi hoàn tất phải đi qua đường sửa có ghi nhật ký kiểm toán.';

export function assertMedicalRecordEditable(record: MedicalRecord): void {
  if (record.status === MedicalRecordStatus.COMPLETED) {
    throw new ConflictException(COMPLETED_MEDICAL_RECORD_MESSAGE);
  }
}

/**
 * Khóa hồ sơ bệnh án bằng cùng chìa advisory lock với `MedicalRecordsService.complete(id)`
 * để chống TOCTOU, rồi đọc lại và bảo đảm hồ sơ chưa chuyển sang COMPLETED.
 */
export async function lockEditableMedicalRecord(
  em: EntityManager,
  medicalRecordId: string,
): Promise<MedicalRecord> {
  await em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [medicalRecordId]);
  const record = await em.findOne(MedicalRecord, { where: { id: medicalRecordId } });
  if (!record) {
    throw new NotFoundException('Không tìm thấy hồ sơ bệnh án');
  }
  assertMedicalRecordEditable(record);
  return record;
}
