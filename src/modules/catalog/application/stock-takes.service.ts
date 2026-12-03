import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { InventoryItem } from '@/modules/catalog/domain/entities/inventory-item.entity';
import { StockTakeItem } from '@/modules/catalog/domain/entities/stock-take-item.entity';
import { StockTake } from '@/modules/catalog/domain/entities/stock-take.entity';
import { Branch } from '@/modules/organization/domain/entities/branch.entity';
import { InventoryReferenceType } from '@/shared/common/enums/inventory-transaction-type.enum';
import { ItemType } from '@/shared/common/enums/item-type.enum';
import { StockTakeStatus } from '@/shared/common/enums/stock-take-status.enum';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { todayInVietnam } from '@/modules/catalog/domain/inventory-allocation.util';
import { InventoryService } from '@/modules/catalog/application/inventory.service';
import {
  ConfirmStockTakeDto,
  CreateStockTakeDto,
  SubmitStockTakeCountsDto,
} from '@/modules/catalog/presentation/dto/create-stock-take.dto';
import { QueryStockTakesDto } from '@/modules/catalog/presentation/dto/query-stock-takes.dto';

const SORTABLE_COLUMNS = new Set(['takenDate', 'createdAt', 'confirmedAt']);

@Injectable()
export class StockTakesService {
  constructor(
    @InjectRepository(StockTake) private readonly stockTakesRepository: Repository<StockTake>,
    @InjectRepository(InventoryItem)
    private readonly inventoryRepository: Repository<InventoryItem>,
    @InjectRepository(Branch) private readonly branchesRepository: Repository<Branch>,
    private readonly inventoryService: InventoryService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateStockTakeDto, createdByUserId?: string): Promise<StockTake> {
    const branch = await this.branchesRepository.findOne({ where: { id: dto.branchId } });
    if (!branch) {
      throw new BadRequestException('Không tìm thấy chi nhánh');
    }

    const stockTakeId = await this.dataSource.transaction(async (em) => {
      const uniqueInventoryItemIds = dto.inventoryItemIds?.length
        ? [...new Set(dto.inventoryItemIds)]
        : null;

      const qb = em
        .createQueryBuilder(InventoryItem, 'inv')
        .innerJoin('inv.item', 'item')
        .where('inv.branchId = :branchId', { branchId: dto.branchId })
        .andWhere('inv.active = true')
        .andWhere('item.itemType NOT IN (:...excludedTypes)', {
          excludedTypes: [ItemType.SERVICE, ItemType.LAB_TEST],
        });

      if (uniqueInventoryItemIds) {
        qb.andWhere('inv.id IN (:...ids)', { ids: uniqueInventoryItemIds });
      }

      const inventoryItems = await qb.getMany();
      if (uniqueInventoryItemIds && inventoryItems.length !== uniqueInventoryItemIds.length) {
        throw new BadRequestException(
          'Một hoặc nhiều dòng tồn kho không thuộc chi nhánh này hoặc là dịch vụ không thể kiểm kê',
        );
      }
      if (inventoryItems.length === 0) {
        throw new BadRequestException(
          'Chi nhánh chưa có mặt hàng tồn kho nào để kiểm kê. Vui lòng tạo phiếu nhập hàng hoặc cập nhật tồn kho trước khi tạo phiếu kiểm kê.',
        );
      }

      const stockTake = await em.save(
        em.create(StockTake, {
          branchId: dto.branchId,
          status: StockTakeStatus.DRAFT,
          takenDate: dto.takenDate ?? todayInVietnam(),
          createdByUserId: createdByUserId ?? null,
          note: dto.note ?? null,
        }),
      );

      await em.save(
        inventoryItems.map((inventoryItem) =>
          em.create(StockTakeItem, {
            stockTakeId: stockTake.id,
            inventoryItemId: inventoryItem.id,
            itemId: inventoryItem.itemId,
            systemQuantity: inventoryItem.inventoryQuantity,
            countedQuantity: null,
          }),
        ),
      );

      return stockTake.id;
    });

    return this.findOne(stockTakeId);
  }

  async findAll(query: QueryStockTakesDto): Promise<PaginatedResultDto<StockTake>> {
    const qb = this.stockTakesRepository
      .createQueryBuilder('stockTake')
      .leftJoinAndSelect('stockTake.branch', 'branch');

    if (query.branchId) {
      qb.andWhere('stockTake.branchId = :branchId', { branchId: query.branchId });
    }
    if (query.status) qb.andWhere('stockTake.status = :status', { status: query.status });
    if (query.search) {
      qb.andWhere('stockTake.stockTakeCode ILIKE :search', { search: `%${query.search}%` });
    }

    const sortBy = query.sortBy && SORTABLE_COLUMNS.has(query.sortBy) ? query.sortBy : 'createdAt';
    qb.orderBy(`stockTake.${sortBy}`, query.sortOrder ?? 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);

    const [data, total] = await qb.getManyAndCount();
    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  async findOne(id: string): Promise<StockTake> {
    const stockTake = await this.stockTakesRepository
      .createQueryBuilder('stockTake')
      .withDeleted()
      .leftJoinAndSelect('stockTake.branch', 'branch')
      .leftJoinAndSelect('stockTake.items', 'line', 'line.deletedAt IS NULL')
      .leftJoinAndSelect('line.item', 'item')
      .where('stockTake.id = :id', { id })
      .andWhere('stockTake.deletedAt IS NULL')
      .getOne();
    if (!stockTake) {
      throw new NotFoundException('Không tìm thấy phiếu kiểm kê');
    }
    return stockTake;
  }

  async submitCounts(id: string, dto: SubmitStockTakeCountsDto): Promise<StockTake> {
    const stockTake = await this.findOne(id);
    this.assertDraft(stockTake);

    const lines = new Map((stockTake.items ?? []).map((line) => [line.id, line]));
    for (const count of dto.items) {
      if (!lines.has(count.stockTakeItemId)) {
        throw new BadRequestException('Dòng kiểm kê không thuộc phiếu này');
      }
    }

    await this.dataSource.transaction(async (em) => {
      for (const count of dto.items) {
        await em.update(
          StockTakeItem,
          { id: count.stockTakeItemId },
          { countedQuantity: count.countedQuantity, note: count.note ?? null },
        );
      }
    });

    return this.findOne(id);
  }

  async confirm(
    id: string,
    dto: ConfirmStockTakeDto,
    confirmedByUserId?: string,
  ): Promise<StockTake> {
    const stockTake = await this.findOne(id);
    this.assertDraft(stockTake);

    const lineById = new Map((stockTake.items ?? []).map((line) => [line.id, line]));
    const pendingCounts = dto.items ?? [];
    for (const count of pendingCounts) {
      if (!lineById.has(count.stockTakeItemId)) {
        throw new BadRequestException('Dòng kiểm kê không thuộc phiếu này');
      }
    }

    const effectiveLines = (stockTake.items ?? []).map((line) => ({
      ...line,
      countedQuantity: line.countedQuantity,
      note: line.note,
    }));
    const effectiveById = new Map(effectiveLines.map((line) => [line.id, line]));
    for (const count of pendingCounts) {
      const target = effectiveById.get(count.stockTakeItemId)!;
      target.countedQuantity = count.countedQuantity;
      if (count.note !== undefined) {
        target.note = count.note ?? null;
      }
    }

    const counted = effectiveLines.filter((line) => line.countedQuantity !== null);
    if (counted.length === 0) {
      throw new ConflictException('Chưa đếm dòng nào - không có gì để xác nhận');
    }

    await this.dataSource.transaction(async (em) => {
      for (const count of pendingCounts) {
        await em.update(
          StockTakeItem,
          { id: count.stockTakeItemId },
          {
            countedQuantity: count.countedQuantity,
            ...(count.note !== undefined ? { note: count.note ?? null } : {}),
          },
        );
      }

      for (const line of counted) {
        const discrepancy = line.countedQuantity! - line.systemQuantity;
        if (discrepancy === 0) {
          continue;
        }

        const inventoryItem = await em.findOneOrFail(InventoryItem, {
          where: { id: line.inventoryItemId },
        });

        await this.inventoryService.adjust(
          {
            itemId: inventoryItem.itemId,
            branchId: inventoryItem.branchId,
            quantityChange: discrepancy,
            note:
              line.note ??
              dto.note ??
              `Kiểm kê ${stockTake.stockTakeCode}: hệ thống ${line.systemQuantity}, đếm ${line.countedQuantity}`,
            referenceType: InventoryReferenceType.STOCK_TAKE,
            referenceId: stockTake.id,
            performedByUserId: confirmedByUserId ?? null,
          },
          em,
        );
      }

      const updated = await em.update(
        StockTake,
        { id: stockTake.id, status: StockTakeStatus.DRAFT },
        {
          status: StockTakeStatus.CONFIRMED,
          confirmedByUserId: confirmedByUserId ?? null,
          confirmedAt: new Date(),
          note: dto.note ?? stockTake.note,
        },
      );
      if (!updated.affected) {
        throw new ConflictException(
          `Phiếu ${stockTake.stockTakeCode} đã thay đổi trạng thái, không thể xác nhận lại`,
        );
      }
    });

    return this.findOne(id);
  }

  async cancel(id: string): Promise<StockTake> {
    const stockTake = await this.findOne(id);
    this.assertDraft(stockTake);

    await this.stockTakesRepository.update({ id }, { status: StockTakeStatus.CANCELLED });
    return this.findOne(id);
  }

  private assertDraft(stockTake: StockTake): void {
    if (stockTake.status !== StockTakeStatus.DRAFT) {
      throw new ConflictException(
        `Phiếu ${stockTake.stockTakeCode} đã ${stockTake.status}, không sửa được nữa`,
      );
    }
  }
}
