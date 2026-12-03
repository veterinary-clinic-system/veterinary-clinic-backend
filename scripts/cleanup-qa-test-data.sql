-- ============================================================================
-- Script vận hành độc lập (KHÔNG chạy tự động trong TypeORM migration)
-- Mục đích (FIX-05 / FIX-06 / P16(1b) / P45(1)):
--   1. Dọn mềm (soft-delete) các bản ghi thú cưng rác phát sinh từ quá trình
--      kiểm thử QA trên DB production mà không phá vỡ khóa ngoại lịch sử
--      (bao gồm hồ sơ cân nặng bất thường > 200 kg như "Béo 1000kg").
--   2. Chuẩn hóa chuỗi cancel_reason tiếng Anh tồn dư từ kiểm thử QA
--      ("Test Concurrency Cleanup") sang tiếng Việt.
--   3. Ngừng kích hoạt (active = false) các bản ghi inventory_items tồn dư gắn
--      với mặt hàng phi tồn kho (items."itemType" IN ('SERVICE', 'LAB_TEST'),
--      ví dụ DV0001–DV0005) mà không xóa cứng dữ liệu lịch sử.
--
-- Cách chạy an toàn (khuyến nghị sao lưu DB trước bằng scripts/backup-db.sh):
--   1. Chạy các câu SELECT xem trước ở Phần 1 để kiểm tra đúng bản ghi mục tiêu.
--   2. Chạy Phần 2 trong transaction; kiểm tra số dòng bị ảnh hưởng trước khi COMMIT.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PHẦN 1: XEM TRƯỚC (CHỈ ĐỌC)
-- ----------------------------------------------------------------------------
SELECT id, pet_code, name, weight, owner_id, created_at
FROM pets
WHERE deleted_at IS NULL
  AND (
    btrim(name) = ''
    OR name IN (
      'TestAncient',
      'TestZero',
      'Béo 1000kg',
      'Milo'' OR ''1''=''1',
      '<script>alert(1)</script>'
    )
    OR name ~* '<\s*/?\s*script'
    OR name ~* '''\s*(or|and)\s*''?1''?\s*=\s*''?1''?'
    OR regexp_replace(btrim(name), '[^[:alnum:]]+', '', 'g') = ''
    OR weight > 200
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

SELECT inv.id AS inventory_item_id,
       inv.branch_id,
       it.code,
       it.item_name,
       it."itemType" AS item_type,
       inv.inventory_quantity,
       inv.active
FROM inventory_items inv
JOIN items it ON it.id = inv.item_id
WHERE inv.deleted_at IS NULL
  AND inv.active = true
  AND it."itemType" IN ('SERVICE', 'LAB_TEST')
ORDER BY it.code ASC, inv.branch_id ASC;

-- ----------------------------------------------------------------------------
-- PHẦN 2: DỌN DỮ LIỆU AN TOÀN (SOFT-DELETE, CHUẨN HÓA & NGỪNG KÍCH HOẠT)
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
      'Béo 1000kg',
      'Milo'' OR ''1''=''1',
      '<script>alert(1)</script>'
    )
    OR name ~* '<\s*/?\s*script'
    OR name ~* '''\s*(or|and)\s*''?1''?\s*=\s*''?1''?'
    OR regexp_replace(btrim(name), '[^[:alnum:]]+', '', 'g') = ''
    OR weight > 200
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

-- 2c. Ngừng kích hoạt inventory_items tồn dư gắn với dịch vụ / xét nghiệm (DV0001–DV0005...)
UPDATE inventory_items inv
SET active = false,
    updated_at = NOW()
FROM items it
WHERE it.id = inv.item_id
  AND inv.deleted_at IS NULL
  AND inv.active = true
  AND it."itemType" IN ('SERVICE', 'LAB_TEST');

COMMIT;
