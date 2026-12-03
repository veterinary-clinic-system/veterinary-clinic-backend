import { BadRequestException } from '@nestjs/common';
import { QueryRunner } from 'typeorm';
import { LabTestOrdersQueueIndex1809000000000 } from '@/shared/database/migrations/1809000000000-LabTestOrdersQueueIndex';
import { LabTestStatus } from '@/shared/common/enums/lab-test-status.enum';
import { LaboratoriesService } from './laboratories.service';

describe('LaboratoriesService.findQueue & migration (BUG-12)', () => {
  function makeService(rawRows: Record<string, unknown>[]) {
    const dataSource = {
      query: jest.fn().mockResolvedValue(rawRows),
    };
    const service = new LaboratoriesService({} as never, dataSource as never);
    return { service, dataSource };
  }

  it('trả về cả id và labTestOrderId trùng khớp, không dùng cast status::text khi lọc mặc định', async () => {
    const orderId = '11111111-1111-4111-8111-111111111111';
    const { service, dataSource } = makeService([
      {
        id: orderId,
        labTestOrderId: orderId,
        testName: 'Công thức máu',
        status: LabTestStatus.ORDERED,
        orderedAt: '2026-10-15T08:00:00.000Z',
        medicalRecordId: 'record-1',
        petId: 'pet-1',
        petCode: 'PET-001',
        petName: 'Milu',
        doctorName: 'BS. An',
        branchId: 'branch-1',
        resultCount: 0,
      },
    ]);

    const rows = await service.findQueue({});

    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(orderId);
    expect(rows[0].labTestOrderId).toBe(orderId);
    expect(rows[0].resultCount).toBe(0);

    const [sql, params] = dataSource.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/"order"\."id"\s+AS\s+"id"/);
    expect(sql).toMatch(/"order"\."id"\s+AS\s+"labTestOrderId"/);
    expect(sql).not.toContain('::text');
    expect(sql).toContain('ANY($1::"lab_test_orders_status_enum"[])');
    expect(params[0]).toEqual([LabTestStatus.ORDERED, LabTestStatus.IN_PROGRESS]);
  });

  it('so sánh enum trực tiếp khi truyền query.status cụ thể', async () => {
    const { service, dataSource } = makeService([]);

    await service.findQueue({ status: LabTestStatus.COMPLETED, branchId: 'branch-1' });

    const [sql, params] = dataSource.query.mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain('::text');
    expect(sql).toContain('"order"."status" = $1::"lab_test_orders_status_enum"');
    expect(params).toEqual([LabTestStatus.COMPLETED, 'branch-1']);
  });

  it('migration 1809000000000 tạo partial index idempotent và drop sạch khi down', async () => {
    const query = jest.fn().mockResolvedValue(undefined);
    const runner = { query } as unknown as QueryRunner;
    const migration = new LabTestOrdersQueueIndex1809000000000();

    await migration.up(runner);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('CREATE INDEX IF NOT EXISTS "idx_lab_test_orders_status_created"'),
    );
    expect(query).toHaveBeenCalledWith(expect.stringContaining('WHERE "deleted_at" IS NULL'));

    query.mockClear();
    await migration.down(runner);
    expect(query).toHaveBeenCalledWith('DROP INDEX IF EXISTS "idx_lab_test_orders_status_created"');
  });
});

describe('LaboratoriesService.saveResults (R2-07)', () => {
  const actor = { userId: 'tech-1' } as never;

  function makeSaveHarness() {
    const ordersRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'order-1',
        status: LabTestStatus.ORDERED,
        resultDate: null,
      }),
    };
    const em = {
      delete: jest.fn().mockResolvedValue(undefined),
      create: jest.fn((_entity: unknown, payload: unknown) => payload),
      save: jest.fn().mockResolvedValue(undefined),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const dataSource = {
      transaction: jest.fn((cb: (manager: typeof em) => Promise<unknown>) => cb(em)),
    };
    const service = new LaboratoriesService(ordersRepository as never, dataSource as never);
    return { service, ordersRepository, dataSource, em };
  }

  it.each([
    ['mảng rỗng và không có resultText', { results: [] }],
    ['resultText toàn khoảng trắng', { results: [], resultText: '   ' }],
    ['resultText là "{}"', { results: [], resultText: '{}' }],
    ['resultText là "{ }"', { results: [], resultText: '{ }' }],
    ['resultText là "[]"', { results: [], resultText: '[]' }],
  ])('từ chối 400 và không chuyển COMPLETED khi %s', async (_label, dto) => {
    const { service, dataSource, em } = makeSaveHarness();

    await expect(service.saveResults('order-1', dto as never, actor)).rejects.toThrow(
      BadRequestException,
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(em.update).not.toHaveBeenCalled();
  });

  it('chấp nhận kết quả nhận xét văn bản có nghĩa dù results rỗng', async () => {
    const { service, em } = makeSaveHarness();

    await service.saveResults(
      'order-1',
      { results: [], resultText: '  Phát hiện nấm men Malassezia  ' },
      actor,
    );

    expect(em.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'order-1' },
      expect.objectContaining({
        status: LabTestStatus.COMPLETED,
        resultText: 'Phát hiện nấm men Malassezia',
      }),
    );
  });

  it('chấp nhận khi có ít nhất 1 chỉ số và chuẩn hóa resultText "{}" thành null', async () => {
    const { service, em } = makeSaveHarness();

    await service.saveResults(
      'order-1',
      {
        results: [{ parameter: 'WBC', value: 11.4, unit: '10^9/L' }],
        resultText: '{}',
      },
      actor,
    );

    expect(em.save).toHaveBeenCalledTimes(1);
    expect(em.update).toHaveBeenCalledWith(
      expect.anything(),
      { id: 'order-1' },
      expect.objectContaining({
        status: LabTestStatus.COMPLETED,
        resultText: null,
      }),
    );
  });
});
