import 'reflect-metadata';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { getMetadataArgsStorage } from 'typeorm';
import { StockTake } from '@/modules/catalog/domain/entities/stock-take.entity';
import { StockTakeItem } from '@/modules/catalog/domain/entities/stock-take-item.entity';
import { PurchaseOrder } from '@/modules/catalog/domain/entities/purchase-order.entity';
import { GoodsReceipt } from '@/modules/catalog/domain/entities/goods-receipt.entity';
import { ConfirmStockTakeDto } from '@/modules/catalog/presentation/dto/create-stock-take.dto';
import { StockTakesService } from './stock-takes.service';
import { PurchaseOrdersService } from './purchase-orders.service';
import { GoodsReceiptsService } from './goods-receipts.service';
import { StockTakeStatus } from '@/shared/common/enums/stock-take-status.enum';
import { ItemType } from '@/shared/common/enums/item-type.enum';
import { InventoryReferenceType } from '@/shared/common/enums/inventory-transaction-type.enum';

describe('Inventory documents code generation, stock-take confirm & soft-deleted items (FIX-17 & FIX-18)', () => {
  it('marks auto-generated stock_take_code, po_code, and receipt_code with insert: false, update: false', () => {
    const columns = getMetadataArgsStorage().columns;

    for (const [target, propertyName] of [
      [StockTake, 'stockTakeCode'],
      [PurchaseOrder, 'poCode'],
      [GoodsReceipt, 'receiptCode'],
    ] as const) {
      const col = columns.find((c) => c.target === target && c.propertyName === propertyName);
      expect(col).toBeDefined();
      expect(col?.options.insert).toBe(false);
      expect(col?.options.update).toBe(false);
    }
  });

  it('validates ConfirmStockTakeDto with optional inline items array', async () => {
    const valid = plainToInstance(ConfirmStockTakeDto, {
      note: 'Xác nhận cuối tháng',
      items: [
        {
          stockTakeItemId: '11111111-1111-4111-8111-111111111111',
          countedQuantity: 5,
          note: 'Thiếu 1 hộp',
        },
      ],
    });
    await expect(validate(valid)).resolves.toHaveLength(0);

    const invalid = plainToInstance(ConfirmStockTakeDto, {
      items: [
        {
          stockTakeItemId: '11111111-1111-4111-8111-111111111111',
          countedQuantity: -2,
        },
      ],
    });
    const errors = await validate(invalid);
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('items');
  });

  function makeQueryBuilderMock(result: unknown) {
    return {
      withDeleted: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(result),
    };
  }

  describe('StockTakesService', () => {
    it('throws 400 with Vietnamese guidance when branch has 0 inventory_items', async () => {
      const branchesRepository = { findOne: jest.fn().mockResolvedValue({ id: 'branch-1' }) };
      const invQb = {
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      };
      const em = {
        createQueryBuilder: jest.fn().mockReturnValue(invQb),
        create: jest.fn(),
        save: jest.fn(),
      };
      const dataSource = {
        transaction: jest.fn((cb: (manager: typeof em) => Promise<unknown>) => cb(em)),
      };
      const service = new StockTakesService(
        {} as never,
        {} as never,
        branchesRepository as never,
        {} as never,
        dataSource as never,
      );

      await expect(service.create({ branchId: 'branch-1' }, 'user-1')).rejects.toThrow(
        new BadRequestException(
          'Chi nhánh chưa có mặt hàng tồn kho nào để kiểm kê. Vui lòng tạo phiếu nhập hàng hoặc cập nhật tồn kho trước khi tạo phiếu kiểm kê.',
        ),
      );
      expect(invQb.innerJoin).toHaveBeenCalledWith('inv.item', 'item');
      expect(invQb.andWhere).toHaveBeenCalledWith('inv.active = true');
      expect(invQb.andWhere).toHaveBeenCalledWith('item.itemType NOT IN (:...excludedTypes)', {
        excludedTypes: [ItemType.SERVICE, ItemType.LAB_TEST],
      });
      expect(em.save).not.toHaveBeenCalled();
    });

    it('excludes SERVICE and LAB_TEST items when creating a branch-wide stock take and rejects explicit service ids', async () => {
      const branchesRepository = { findOne: jest.fn().mockResolvedValue({ id: 'branch-1' }) };
      const invQb = {
        innerJoin: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest
          .fn()
          .mockResolvedValue([{ id: 'inv-med-1', itemId: 'item-med-1', inventoryQuantity: 12 }]),
      };
      const em = {
        createQueryBuilder: jest.fn().mockReturnValue(invQb),
        create: jest.fn((_entity: unknown, payload: unknown) => payload),
        save: jest.fn(async (payload: unknown) =>
          Array.isArray(payload) ? payload : { id: 'st-new', ...(payload as object) },
        ),
      };
      const dataSource = {
        transaction: jest.fn((cb: (manager: typeof em) => Promise<unknown>) => cb(em)),
      };
      const detailQb = makeQueryBuilderMock({ id: 'st-new', items: [] });
      const service = new StockTakesService(
        { createQueryBuilder: jest.fn().mockReturnValue(detailQb) } as never,
        {} as never,
        branchesRepository as never,
        {} as never,
        dataSource as never,
      );

      await service.create({ branchId: 'branch-1' }, 'user-1');

      expect(invQb.andWhere).toHaveBeenCalledWith('item.itemType NOT IN (:...excludedTypes)', {
        excludedTypes: [ItemType.SERVICE, ItemType.LAB_TEST],
      });
      expect(em.save).toHaveBeenCalledWith([
        expect.objectContaining({
          stockTakeId: 'st-new',
          inventoryItemId: 'inv-med-1',
          itemId: 'item-med-1',
          systemQuantity: 12,
        }),
      ]);

      await expect(
        service.create(
          { branchId: 'branch-1', inventoryItemIds: ['inv-med-1', 'inv-svc-1'] },
          'user-1',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('saves inline counts, adjusts inventory, and confirms in one transaction', async () => {
      const draftStockTake = {
        id: 'st-1',
        stockTakeCode: 'KK00001',
        branchId: 'branch-1',
        status: StockTakeStatus.DRAFT,
        note: null,
        items: [
          {
            id: 'line-1',
            inventoryItemId: 'inv-1',
            itemId: 'item-1',
            systemQuantity: 10,
            countedQuantity: null,
            note: null,
          },
          {
            id: 'line-2',
            inventoryItemId: 'inv-2',
            itemId: 'item-2',
            systemQuantity: 5,
            countedQuantity: null,
            note: null,
          },
        ],
      };
      const confirmedStockTake = { ...draftStockTake, status: StockTakeStatus.CONFIRMED };

      const qb = makeQueryBuilderMock(draftStockTake);
      qb.getOne.mockResolvedValueOnce(draftStockTake).mockResolvedValueOnce(confirmedStockTake);

      const stockTakesRepository = {
        createQueryBuilder: jest.fn().mockReturnValue(qb),
      };
      const em = {
        update: jest.fn().mockResolvedValue({ affected: 1 }),
        findOneOrFail: jest.fn().mockResolvedValue({
          id: 'inv-1',
          itemId: 'item-1',
          branchId: 'branch-1',
        }),
      };
      const dataSource = {
        transaction: jest.fn((cb: (manager: typeof em) => Promise<unknown>) => cb(em)),
      };
      const inventoryService = {
        adjust: jest.fn().mockResolvedValue(undefined),
      };

      const service = new StockTakesService(
        stockTakesRepository as never,
        {} as never,
        {} as never,
        inventoryService as never,
        dataSource as never,
      );

      const result = await service.confirm(
        'st-1',
        {
          note: 'Kiểm kê cuối tháng',
          items: [
            { stockTakeItemId: 'line-1', countedQuantity: 8, note: 'Vỡ 2 lọ' },
            { stockTakeItemId: 'line-2', countedQuantity: 5 },
          ],
        },
        'user-1',
      );

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(em.update).toHaveBeenCalledWith(
        StockTakeItem,
        { id: 'line-1' },
        { countedQuantity: 8, note: 'Vỡ 2 lọ' },
      );
      expect(em.update).toHaveBeenCalledWith(
        StockTakeItem,
        { id: 'line-2' },
        { countedQuantity: 5 },
      );
      expect(inventoryService.adjust).toHaveBeenCalledTimes(1);
      expect(inventoryService.adjust).toHaveBeenCalledWith(
        expect.objectContaining({
          itemId: 'item-1',
          branchId: 'branch-1',
          quantityChange: -2,
          note: 'Vỡ 2 lọ',
          referenceType: InventoryReferenceType.STOCK_TAKE,
          referenceId: 'st-1',
          performedByUserId: 'user-1',
        }),
        em,
      );
      expect(em.update).toHaveBeenCalledWith(
        StockTake,
        { id: 'st-1', status: StockTakeStatus.DRAFT },
        expect.objectContaining({
          status: StockTakeStatus.CONFIRMED,
          confirmedByUserId: 'user-1',
          note: 'Kiểm kê cuối tháng',
        }),
      );
      expect(result.status).toBe(StockTakeStatus.CONFIRMED);
    });

    it('rejects confirm when an inline item does not belong to the stock take', async () => {
      const qb = makeQueryBuilderMock({
        id: 'st-1',
        stockTakeCode: 'KK00001',
        status: StockTakeStatus.DRAFT,
        items: [{ id: 'line-1', systemQuantity: 10, countedQuantity: null }],
      });
      const dataSource = { transaction: jest.fn() };
      const service = new StockTakesService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
        {} as never,
        {} as never,
        dataSource as never,
      );

      await expect(
        service.confirm('st-1', {
          items: [{ stockTakeItemId: 'other-line', countedQuantity: 4 }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('rejects confirm with ConflictException when no lines were counted', async () => {
      const qb = makeQueryBuilderMock({
        id: 'st-1',
        stockTakeCode: 'KK00001',
        status: StockTakeStatus.DRAFT,
        items: [{ id: 'line-1', systemQuantity: 10, countedQuantity: null }],
      });
      const dataSource = { transaction: jest.fn() };
      const service = new StockTakesService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
        {} as never,
        {} as never,
        dataSource as never,
      );

      await expect(service.confirm('st-1', {})).rejects.toBeInstanceOf(ConflictException);
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('uses withDeleted() on findOne while still filtering stockTake.deletedAt IS NULL', async () => {
      const qb = makeQueryBuilderMock({
        id: 'st-1',
        items: [{ id: 'line-1', item: { id: 'item-1', deletedAt: new Date() } }],
      });
      const service = new StockTakesService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const res = await service.findOne('st-1');
      expect(res.items?.[0].item.id).toBe('item-1');
      expect(qb.withDeleted).toHaveBeenCalledTimes(1);
      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith('line.item', 'item');
      expect(qb.andWhere).toHaveBeenCalledWith('stockTake.deletedAt IS NULL');
    });
  });

  describe('PurchaseOrdersService.findOne & GoodsReceiptsService.findOne with soft-deleted items', () => {
    it('loads soft-deleted item in PurchaseOrdersService.findOne while excluding deleted PO', async () => {
      const qb = makeQueryBuilderMock({
        id: 'po-1',
        items: [{ id: 'poi-1', item: { id: 'item-deleted', deletedAt: new Date() } }],
      });
      const service = new PurchaseOrdersService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const order = await service.findOne('po-1');
      expect(order.items?.[0].item.id).toBe('item-deleted');
      expect(qb.withDeleted).toHaveBeenCalledTimes(1);
      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith('line.item', 'item');
      expect(qb.andWhere).toHaveBeenCalledWith('po.deletedAt IS NULL');

      qb.getOne.mockResolvedValueOnce(null);
      await expect(service.findOne('po-deleted')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('loads soft-deleted item in GoodsReceiptsService.findOne while excluding deleted receipt', async () => {
      const qb = makeQueryBuilderMock({
        id: 'gr-1',
        items: [{ id: 'gri-1', item: { id: 'item-deleted', deletedAt: new Date() } }],
      });
      const service = new GoodsReceiptsService(
        { createQueryBuilder: jest.fn().mockReturnValue(qb) } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const receipt = await service.findOne('gr-1');
      expect(receipt.items?.[0].item.id).toBe('item-deleted');
      expect(qb.withDeleted).toHaveBeenCalledTimes(1);
      expect(qb.leftJoinAndSelect).toHaveBeenCalledWith('line.item', 'item');
      expect(qb.andWhere).toHaveBeenCalledWith('receipt.deletedAt IS NULL');

      qb.getOne.mockResolvedValueOnce(null);
      await expect(service.findOne('gr-deleted')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
