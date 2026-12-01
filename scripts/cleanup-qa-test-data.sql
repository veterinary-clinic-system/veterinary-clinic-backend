-- ============================================================================
-- Script vận hành độc lập (KHÔNG chạy tự động trong TypeORM migration)
-- Mục đích (FIX-05 / FIX-06):
--   1. Dọn mềm (soft-delete) các bản ghi thú cưng rác phát sinh từ quá trình
--      kiểm thử QA trên DB production mà không phá vỡ khóa ngoại lịch sử.
--   2. Chuẩn hóa chuỗi cancel_reason tiếng Anh tồn dư từ kiểm thử QA
--      ("Test Concurrency Cleanup") sang tiếng Việt.
--
-- Cách chạy an toàn (khuyến nghị sao lưu DB trước bằng scripts/backup-db.sh):
--   1. Chạy các câu SELECT xem trước ở Phần 1 để kiểm tra đúng bản ghi mục tiêu.
--   2. Chạy Phần 2 trong transaction; kiểm tra số dòng bị ảnh hưởng trước khi COMMIT.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PHẦN 1: XEM TRƯỚC (CHỈ ĐỌC)
-- ----------------------------------------------------------------------------
SELECT id, pet_code, name, owner_id, created_at
FROM pets
WHERE deleted_at IS NULL
  AND (
    btrim(name) = ''
    OR name IN (
      'TestAncient',
      'TestZero',
      'Milo'' OR ''1''=''1',
      '<script>alert(1)</script>'
    )
    OR name ~* '<\s*/?\s*script'
    OR name ~* '''\s*(or|and)\s*''?1''?\s*=\s*''?1''?'
    OR regexp_replace(btrim(name), '[^[:alnum:]]+', '', 'g') = ''
  )
ORDER BY created_at DESC;

SELECT id, status, cancel_reason, cancelled_at
FROM appointments
WHERE cancel_reason ILIKE 'Test Concurrency Cleanup'
ORDER BY cancelled_at DESC NULLS LAST;

SELECT id, status, cancel_reason, finished_at
FROM queue_entries
WHERE cancel_reason ILIKE 'Test Concurrency Cleanup'
ORDER BY finished_at DESC NULLS LAST;

-- ----------------------------------------------------------------------------
-- PHẦN 2: DỌN DỮ LIỆU AN TOÀN (SOFT-DELETE & CHUẨN HÓA TIẾNG VIỆT)
-- ----------------------------------------------------------------------------
BEGIN;

-- 2a. Xóa mềm các hồ sơ thú cưng rác từ QA (bảo toàn khóa ngoại lịch hẹn/hóa đơn/bệnh án)
UPDATE pets
SET deleted_at = NOW(),
    updated_at = NOW()
WHERE deleted_at IS NULL
  AND (
    btrim(name) = ''
    OR name IN (
      'TestAncient',
      'TestZero',
      'Milo'' OR ''1''=''1',
      '<script>alert(1)</script>'
    )
    OR name ~* '<\s*/?\s*script'
    OR name ~* '''\s*(or|and)\s*''?1''?\s*=\s*''?1''?'
    OR regexp_replace(btrim(name), '[^[:alnum:]]+', '', 'g') = ''
  );

-- 2b. Chuẩn hóa lý do hủy tiếng Anh tồn dư từ test QA sang tiếng Việt
UPDATE appointments
SET cancel_reason = 'Hệ thống tự hủy: dọn dữ liệu kiểm thử',
    updated_at = NOW()
WHERE cancel_reason ILIKE 'Test Concurrency Cleanup';

UPDATE queue_entries
SET cancel_reason = 'Hệ thống tự hủy: dọn dữ liệu kiểm thử',
    updated_at = NOW()
WHERE cancel_reason ILIKE 'Test Concurrency Cleanup';

COMMIT;
