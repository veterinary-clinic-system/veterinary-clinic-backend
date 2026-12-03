import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { InventoryBatch } from '@/modules/catalog/domain/entities/inventory-batch.entity';
import { InventoryItem } from '@/modules/catalog/domain/entities/inventory-item.entity';
import { InventoryTransaction } from '@/modules/catalog/domain/entities/inventory-transaction.entity';
import { IssueInventoryDto } from '@/modules/catalog/presentation/dto/issue-inventory.dto';
import { InventoryTransactionType } from '@/shared/common/enums/inventory-transaction-type.enum';
import { InventoryAlertsService } from './inventory-alerts.service';
import { InventoryService } from './inventory.service';

describe('R2-13 / P47: InventoryAlertsService & InventoryService expired batch disposal', () => {
  describe('IssueInventoryDto.batchId', () => {
    it('chấp nhận batchId UUID hợp lệ và từ chối chuỗi không phải UUID', async () => {
      const valid = plainToInstance(IssueInventoryDto, {
        itemId: '11111111-1111-4111-8111-111111111111',
        branchId: '22222222-2222-4222-8222-222222222222',
        quantity: 2,
        type: InventoryTransactionType.EXPIRED,
        batchId: '33333333-3333-4333-8333-333333333333',
        note: 'Xuất hủy lô hết hạn',
      });
      await expect(validate(valid)).resolves.toHaveLength(0);

      const invalid = plainToInstance(IssueInventoryDto, {
        itemId: '11111111-1111-4111-8111-111111111111',
        branchId: '22222222-2222-4222-8222-222222222222',
        quantity: 2,
        type: InventoryTransactionType.EXPIRED,
        batchId: 'not-a-uuid',
        note: 'Xuất hủy lô hết hạn',
      });
      const errors = await validate(invalid);
      expect(errors.some((e) => e.property === 'batchId')).toBe(true);
    });
  });

  describe('InventoryAlertsService.collect', () => {
    it('dùng đúng cột "itemType" NOT IN (SERVICE, LAB_TEST), múi giờ Asia/Ho_Chi_Minh và inv.active = true', async () => {
      const query = jest.fn().mockResolvedValue([]);
      const service = new InventoryAlertsService({ query } as never, {} as never, {} as never);

      await service.collect('branch-1');

      expect(query).toHaveBeenCalledTimes(2);
      const [stockSql] = query.mock.calls[0] as [string];
      const [expirySql] = query.mock.calls[1] as [string];

      expect(stockSql).not.toContain('"item_type"');
      expect(stockSql).toContain(`item."itemType" NOT IN ('SERVICE', 'LAB_TEST')`);
      expect(stockSql).toContain(
        `batch."expiry_date" >= (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`,
      );
      expect(stockSql).toContain('inv."active" = true');

      expect(expirySql).not.toContain('"item_type"');
      expect(expirySql).toContain(`item."itemType" NOT IN ('SERVICE', 'LAB_TEST')`);
      expect(expirySql).toContain(`(NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`);
      expect(expirySql).toContain('inv."active" = true');
    });
  });

  describe('InventoryService.issue với EXPIRED và batchId', () => {
    function buildService(batches: Partial<InventoryBatch>[]) {
      const decrements: { id: string; quantity: number }[] = [];
      const insertedTransactions: Partial<InventoryTransaction>[] = [];
      const invItem = {
        id: 'inv-1',
        itemId: 'item-1',
        branchId: 'branch-1',
        inventoryQuantity: batches.reduce((sum, b) => sum + (b.quantity ?? 0), 0),
        active: true,
      } as InventoryItem;

      const batchRows = batches.map((b) => ({
        id: b.id!,
        inventoryItemId: 'inv-1',
        batchNo: b.batchNo ?? `LO-${b.id}`,
        expiryDate: b.expiryDate ?? null,
        quantity: b.quantity ?? 0,
        receivedAt: b.receivedAt ?? new Date('2026-01-01T00:00:00Z'),
      }));

      const em = {
        query: jest.fn().mockResolvedValue(undefined),
        findOne: jest.fn(async (entity: unknown, opts?: { where?: { id?: string } }) => {
          if (entity === InventoryItem) return invItem;
          if (entity === InventoryBatch && opts?.where?.id) {
            return batchRows.find((row) => row.id === opts.where?.id) ?? null;
          }
          return null;
        }),
        find: jest.fn(async (entity: unknown) => {
          if (entity === InventoryBatch) {
            return batchRows;
          }
          return [];
        }),
        decrement: jest.fn(
          async (_entity: unknown, criteria: { id: string }, _col: string, value: number) => {
            decrements.push({ id: criteria.id, quantity: value });
            return undefined;
          },
        ),
        insert: jest.fn(async (entity: unknown, rows: Partial<InventoryTransaction>[]) => {
          if (entity === InventoryTransaction) {
            insertedTransactions.push(...rows);
          }
          return undefined;
        }),
        save: jest.fn(async (value: unknown) => value),
      };

      const dataSource = {
        transaction: jest.fn((work: (manager: typeof em) => Promise<unknown>) => work(em)),
      };

      const service = new InventoryService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        dataSource as never,
      );

      return { service, em, invItem, decrements, insertedTransactions };
    }

    it('cho phép xuất hủy lô đã hết hạn theo batchId cụ thể', async () => {
      const { service, invItem, decrements, insertedTransactions } = buildService([
        { id: 'batch-exp', batchNo: 'LOT-OLD', expiryDate: '2020-01-01', quantity: 5 },
        { id: 'batch-ok', batchNo: 'LOT-NEW', expiryDate: '2099-12-31', quantity: 10 },
      ]);

      const allocations = await service.issue({
        itemId: 'item-1',
        branchId: 'branch-1',
        quantity: 3,
        type: InventoryTransactionType.EXPIRED,
        batchId: 'batch-exp',
      });

      expect(allocations).toEqual([{ batchId: 'batch-exp', batchNo: 'LOT-OLD', quantity: 3 }]);
      expect(decrements).toEqual([{ id: 'batch-exp', quantity: 3 }]);
      expect(invItem.inventoryQuantity).toBe(12);
      expect(insertedTransactions).toHaveLength(1);
      expect(insertedTransactions[0]).toMatchObject({
        batchId: 'batch-exp',
        quantityChange: -3,
        type: InventoryTransactionType.EXPIRED,
      });
    });

    it('từ chối 400 nếu xuất hủy (EXPIRED) vào lô vẫn còn hạn', async () => {
      const { service } = buildService([
        { id: 'batch-ok', batchNo: 'LOT-NEW', expiryDate: '2099-12-31', quantity: 10 },
      ]);

      await expect(
        service.issue({
          itemId: 'item-1',
          branchId: 'branch-1',
          quantity: 1,
          type: InventoryTransactionType.EXPIRED,
          batchId: 'batch-ok',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('từ chối 409 nếu bán hàng (SALE) chọn trực tiếp lô đã hết hạn', async () => {
      const { service } = buildService([
        { id: 'batch-exp', batchNo: 'LOT-OLD', expiryDate: '2020-01-01', quantity: 5 },
      ]);

      await expect(
        service.issue({
          itemId: 'item-1',
          branchId: 'branch-1',
          quantity: 1,
          type: InventoryTransactionType.SALE,
          batchId: 'batch-exp',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('tự động chọn lô đã hết hạn theo hạn cũ nhất khi type = EXPIRED không truyền batchId', async () => {
      const { service, decrements } = buildService([
        { id: 'batch-exp-2', batchNo: 'LOT-2', expiryDate: '2022-05-01', quantity: 4 },
        { id: 'batch-exp-1', batchNo: 'LOT-1', expiryDate: '2021-01-01', quantity: 2 },
        { id: 'batch-ok', batchNo: 'LOT-OK', expiryDate: '2099-01-01', quantity: 50 },
      ]);

      const allocations = await service.issue({
        itemId: 'item-1',
        branchId: 'branch-1',
        quantity: 5,
        type: InventoryTransactionType.EXPIRED,
      });

      expect(allocations).toEqual([
        { batchId: 'batch-exp-1', batchNo: 'LOT-1', quantity: 2 },
        { batchId: 'batch-exp-2', batchNo: 'LOT-2', quantity: 3 },
      ]);
      expect(decrements).toEqual([
        { id: 'batch-exp-1', quantity: 2 },
        { id: 'batch-exp-2', quantity: 3 },
      ]);
    });
  });
});
