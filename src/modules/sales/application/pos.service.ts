import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, LessThan, Repository } from 'typeorm';
import { PaymentsService, hydrateInvoiceBatchAllocations } from '@/modules/billing/application';
import { InvoiceItem } from '@/modules/billing/domain/entities/invoice-item.entity';
import { Invoice } from '@/modules/billing/domain/entities/invoice.entity';
import { InventoryService } from '@/modules/catalog/application';
import { Item } from '@/modules/catalog/domain/entities/item.entity';
import { User } from '@/modules/identity/domain/entities/user.entity';
import { Branch } from '@/modules/organization/domain/entities/branch.entity';
import { CartItem } from '@/modules/sales/domain/entities/cart-item.entity';
import { Cart } from '@/modules/sales/domain/entities/cart.entity';
import { CartStatus } from '@/shared/common/enums/cart-status.enum';
import {
  InventoryReferenceType,
  InventoryTransactionType,
} from '@/shared/common/enums/inventory-transaction-type.enum';
import { InvoiceSource } from '@/shared/common/enums/invoice-source.enum';
import { ItemType } from '@/shared/common/enums/item-type.enum';
import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { AddCartItemDto } from '@/modules/sales/presentation/dto/add-cart-item.dto';
import { CheckoutCartDto } from '@/modules/sales/presentation/dto/checkout-cart.dto';
import { CreateCartDto } from '@/modules/sales/presentation/dto/create-cart.dto';
import { QueryCartsDto } from '@/modules/sales/presentation/dto/query-carts.dto';
import { SearchPosProductsDto } from '@/modules/sales/presentation/dto/search-pos-products.dto';
import { SetCartDiscountDto } from '@/modules/sales/presentation/dto/set-cart-discount.dto';

const CART_DETAIL_RELATIONS = ['items', 'items.item', 'customer', 'branch'];
const SORTABLE_COLUMNS = new Set(['createdAt', 'updatedAt']);

const SELLABLE_ITEM_TYPES: readonly ItemType[] = [ItemType.PRODUCT, ItemType.MEDICATION];

const CART_ABANDON_AFTER_HOURS = 24;

export interface PosProductRow {
  itemId: string;
  itemName: string;
  imageUrl: string;
  code: string;
  itemType: ItemType;
  unitPrice: number;
  sku: string | null;
  unit: string | null;

  availableQuantity: number;
}

export interface CartItemStock {
  cartItemId: string;
  itemId: string;
  itemName: string;
  requested: number;

  availableQuantity: number;
  insufficientStock: boolean;
}

export interface CartView {
  cart: Cart;
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  stockCheck: CartItemStock[];
  hasInsufficientStock: boolean;
}

@Injectable()
export class PosService {
  private readonly logger = new Logger(PosService.name);

  constructor(
    @InjectRepository(Cart) private readonly cartsRepository: Repository<Cart>,
    @InjectRepository(Branch) private readonly branchesRepository: Repository<Branch>,
    @InjectRepository(User) private readonly usersRepository: Repository<User>,
    private readonly inventoryService: InventoryService,
    private readonly paymentsService: PaymentsService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  async createCart(dto: CreateCartDto, staffUserId?: string): Promise<CartView> {
    const branch = await this.branchesRepository.findOne({ where: { id: dto.branchId } });
    if (!branch) {
      throw new BadRequestException('Không tìm thấy chi nhánh');
    }
    if (dto.customerId) {
      const customer = await this.usersRepository.findOne({ where: { id: dto.customerId } });
      if (!customer) {
        throw new BadRequestException('Không tìm thấy khách hàng');
      }
    }

    const cart = await this.cartsRepository.save(
      this.cartsRepository.create({
        branchId: dto.branchId,
        customerId: dto.customerId ?? null,
        staffUserId: staffUserId ?? null,
        status: CartStatus.OPEN,
        discountAmount: 0,
        note: dto.note ?? null,
      }),
    );

    return this.viewOf(cart.id);
  }

  async findOne(id: string): Promise<CartView> {
    return this.viewOf(id);
  }

  async findAll(query: QueryCartsDto): Promise<PaginatedResultDto<Cart>> {
    const qb = this.cartsRepository
      .createQueryBuilder('cart')
      .leftJoinAndSelect('cart.items', 'item')
      .leftJoinAndSelect('item.item', 'catalogItem')
      .leftJoinAndSelect('cart.customer', 'customer');

    if (query.branchId) qb.andWhere('cart.branchId = :branchId', { branchId: query.branchId });
    if (query.status) qb.andWhere('cart.status = :status', { status: query.status });
    if (query.staffUserId) {
      qb.andWhere('cart.staffUserId = :staffUserId', { staffUserId: query.staffUserId });
    }

    const sortBy = query.sortBy && SORTABLE_COLUMNS.has(query.sortBy) ? query.sortBy : 'updatedAt';
    qb.orderBy(`cart.${sortBy}`, query.sortOrder ?? 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);

    const [data, total] = await qb.getManyAndCount();
    return new PaginatedResultDto(data, total, query.page, query.limit);
  }

  async searchProducts(query: SearchPosProductsDto): Promise<PosProductRow[]> {
    const search = query.search?.trim();

    return this.dataSource.query(
      `
      SELECT item."id"                       AS "itemId",
             item."item_name"                AS "itemName",
             item."image_url"                AS "imageUrl",
             item."code"                     AS "code",
             item."itemType"                 AS "itemType",
             item."unit_price"::bigint       AS "unitPrice",
             product."sku"                   AS "sku",
             COALESCE(product."unit", medication."unit") AS "unit",
             COALESCE(
               SUM(batch."quantity") FILTER (
                 WHERE batch."quantity" > 0
                   AND (batch."expiry_date" IS NULL OR batch."expiry_date" >= (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
               ), 0
             )::int                          AS "availableQuantity"
      FROM "items" item
      LEFT JOIN "products" product
             ON product."item_id" = item."id" AND product."deleted_at" IS NULL
      LEFT JOIN "medications" medication
             ON medication."item_id" = item."id" AND medication."deleted_at" IS NULL
      LEFT JOIN "inventory_items" inv
             ON inv."item_id" = item."id"
            AND inv."branch_id" = $1
            AND inv."deleted_at" IS NULL
            AND inv."active" = true
      LEFT JOIN "inventory_batches" batch
             ON batch."inventory_item_id" = inv."id" AND batch."deleted_at" IS NULL
      WHERE item."deleted_at" IS NULL
        AND item."active" = true
        AND item."itemType" = ANY($2)
        AND ($3::text IS NULL
             OR item."item_name" ILIKE '%' || $3 || '%'
             OR item."code" ILIKE '%' || $3 || '%'
             OR product."sku" ILIKE '%' || $3 || '%')
      GROUP BY item."id", product."sku", product."unit", medication."unit"
      ORDER BY item."item_name"
      LIMIT $4
      `,
      [query.branchId, SELLABLE_ITEM_TYPES, search || null, query.limit],
    );
  }

  async addItem(cartId: string, dto: AddCartItemDto): Promise<CartView> {
    await this.dataSource.transaction(async (em) => {
      await this.lock(em, cartId);
      const cart = await this.loadOpenCart(em, cartId);
      const item = await this.loadSellableItem(em, dto.itemId);

      const existing = await em.findOne(CartItem, { where: { cartId, itemId: dto.itemId } });
      const quantity = (existing?.quantity ?? 0) + dto.quantity;

      await this.assertEnoughStock(em, cart.branchId, item, quantity);

      if (existing) {
        existing.quantity = quantity;

        existing.unitPrice = item.unitPrice;
        await em.save(existing);
      } else {
        await em.save(
          em.create(CartItem, {
            cartId,
            itemId: dto.itemId,
            quantity: dto.quantity,
            unitPrice: item.unitPrice,
          }),
        );
      }

      await this.touch(em, cartId);
    });

    return this.viewOf(cartId);
  }

  async setItemQuantity(cartId: string, itemId: string, quantity: number): Promise<CartView> {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new BadRequestException('Số lượng phải là số nguyên dương');
    }

    await this.dataSource.transaction(async (em) => {
      await this.lock(em, cartId);
      const cart = await this.loadOpenCart(em, cartId);

      const line = await em.findOne(CartItem, { where: { cartId, itemId } });
      if (!line) {
        throw new NotFoundException('Dòng hàng không có trong giỏ');
      }
      const item = await this.loadSellableItem(em, itemId);
      await this.assertEnoughStock(em, cart.branchId, item, quantity);

      line.quantity = quantity;
      line.unitPrice = item.unitPrice;
      await em.save(line);
      await this.touch(em, cartId);
    });

    return this.viewOf(cartId);
  }

  async removeItem(cartId: string, itemId: string): Promise<CartView> {
    await this.dataSource.transaction(async (em) => {
      await this.lock(em, cartId);
      await this.loadOpenCart(em, cartId);

      const result = await em.delete(CartItem, { cartId, itemId });
      if (!result.affected) {
        throw new NotFoundException('Dòng hàng không có trong giỏ');
      }
      await this.touch(em, cartId);
    });

    return this.viewOf(cartId);
  }

  async setDiscount(
    cartId: string,
    dto: SetCartDiscountDto,
    actorUserId?: string,
  ): Promise<CartView> {
    if ((dto.amount === undefined) === (dto.percent === undefined)) {
      throw new BadRequestException('Chỉ nhập MỘT trong hai: số tiền giảm hoặc phần trăm giảm');
    }

    await this.dataSource.transaction(async (em) => {
      await this.lock(em, cartId);
      await this.loadOpenCart(em, cartId);

      const subtotal = await this.subtotalOf(em, cartId);
      const amount = dto.amount ?? Math.round((subtotal * (dto.percent as number)) / 100);

      if (amount > subtotal) {
        throw new ConflictException(
          `Giảm giá ${amount} vượt quá tạm tính ${subtotal} của giỏ hàng`,
        );
      }

      await em.update(
        Cart,
        { id: cartId },
        {
          discountAmount: amount,
          discountByUserId: amount > 0 ? (actorUserId ?? null) : null,
          discountNote: dto.note ?? null,
          updatedAt: new Date(),
        },
      );
    });

    return this.viewOf(cartId);
  }

  async abandon(cartId: string): Promise<CartView> {
    const cart = await this.cartsRepository.findOne({ where: { id: cartId } });
    if (!cart) {
      throw new NotFoundException('Không tìm thấy giỏ hàng');
    }
    if (cart.status !== CartStatus.OPEN) {
      throw new ConflictException(`Giỏ hàng đang ở trạng thái ${cart.status}, không huỷ được`);
    }
    await this.cartsRepository.update({ id: cartId }, { status: CartStatus.ABANDONED });
    return this.viewOf(cartId);
  }

  async checkout(
    cartId: string,
    dto: CheckoutCartDto,
    staffUserId?: string,
  ): Promise<{ cart: Cart; invoice: Invoice }> {
    const invoiceId = await this.dataSource.transaction(async (em) => {
      await this.lock(em, cartId);

      const cart = await em.findOne(Cart, { where: { id: cartId }, relations: ['items'] });
      if (!cart) {
        throw new NotFoundException('Không tìm thấy giỏ hàng');
      }
      if (cart.status !== CartStatus.OPEN) {
        throw new ConflictException(
          `Giỏ hàng đang ở trạng thái ${cart.status}, không thanh toán được nữa`,
        );
      }
      const lines = cart.items ?? [];
      if (lines.length === 0) {
        throw new ConflictException('Giỏ hàng trống, không có gì để thanh toán');
      }

      const shortages: string[] = [];
      for (const line of lines) {
        const available = await this.inventoryService.getAvailable(line.itemId, cart.branchId, em);
        if (available < line.quantity) {
          shortages.push(`${line.item.itemName}: can ${line.quantity}, kha dung ${available}`);
        }
      }
      if (shortages.length > 0) {
        throw new ConflictException(`Không đủ tồn kho - ${shortages.join('; ')}`);
      }

      const priced = await Promise.all(
        lines.map(async (line) => {
          const item = await em.findOneOrFail(Item, { where: { id: line.itemId } });
          return { itemId: line.itemId, price: item.unitPrice, quantity: line.quantity };
        }),
      );

      const subtotal = priced.reduce((sum, line) => sum + line.price * line.quantity, 0);
      const discountAmount = cart.discountAmount;

      if (discountAmount > subtotal) {
        throw new ConflictException(
          `Giảm giá ${discountAmount} vượt quá tạm tính ${subtotal} - đặt lại giảm giá trước khi thanh toán`,
        );
      }
      const totalAmount = subtotal - discountAmount;

      const invoice = await em.save(
        em.create(Invoice, {
          source: InvoiceSource.POS,
          appointmentId: null,
          customerId: cart.customerId,
          branchId: cart.branchId,
          subtotal,
          discountAmount,
          taxAmount: 0,
          totalAmount,
          items: priced.map((line) => em.create(InvoiceItem, line)),
        }),
      );

      const invoiceCode = (
        await em.findOneOrFail(Invoice, {
          where: { id: invoice.id },
          select: { invoiceCode: true },
        })
      ).invoiceCode;

      const amountPaid = dto.amountPaid ?? totalAmount;
      if (amountPaid > 0) {
        await this.paymentsService.record(
          {
            invoiceId: invoice.id,
            amount: amountPaid,
            method: dto.paymentMethod,
            referenceCode: dto.referenceCode ?? null,
            receivedByUserId: staffUserId ?? null,
            note: dto.note ?? null,
          },
          em,
        );
      } else {
        await this.paymentsService.syncStatus(em, invoice.id);
      }

      for (const line of priced) {
        await this.inventoryService.issue(
          {
            itemId: line.itemId,
            branchId: cart.branchId,
            quantity: line.quantity,
            type: InventoryTransactionType.SALE,
            referenceType: InventoryReferenceType.INVOICE,
            referenceId: invoice.id,
            performedByUserId: staffUserId ?? null,
            note: `Bán lẻ theo hoá đơn ${invoiceCode}`,
          },
          em,
        );
      }

      await em.update(
        Cart,
        { id: cartId },
        { status: CartStatus.CHECKED_OUT, invoiceId: invoice.id },
      );

      return invoice.id;
    });

    const [cart, invoice] = await Promise.all([
      this.cartsRepository.findOneOrFail({
        where: { id: cartId },
        relations: CART_DETAIL_RELATIONS,
      }),
      this.dataSource.manager.findOneOrFail(Invoice, {
        where: { id: invoiceId },
        relations: ['items', 'items.item', 'customer', 'branch'],
      }),
    ]);
    await hydrateInvoiceBatchAllocations(this.dataSource.manager, invoice);
    return { cart, invoice };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async abandonStaleCarts(): Promise<number> {
    const threshold = new Date(Date.now() - CART_ABANDON_AFTER_HOURS * 60 * 60 * 1000);
    const result = await this.cartsRepository.update(
      { status: CartStatus.OPEN, updatedAt: LessThan(threshold) },
      { status: CartStatus.ABANDONED },
    );

    if (result.affected) {
      this.logger.log(
        `Đã đánh dấu ${result.affected} giỏ hàng bỏ dở (không động gì quá ${CART_ABANDON_AFTER_HOURS}h)`,
      );
    }
    return result.affected ?? 0;
  }

  private async viewOf(cartId: string): Promise<CartView> {
    const cart = await this.cartsRepository.findOne({
      where: { id: cartId },
      relations: CART_DETAIL_RELATIONS,
    });
    if (!cart) {
      throw new NotFoundException('Không tìm thấy giỏ hàng');
    }

    const stockCheck: CartItemStock[] = [];
    for (const line of cart.items ?? []) {
      const availableQuantity = await this.inventoryService.getAvailable(
        line.itemId,
        cart.branchId,
      );
      stockCheck.push({
        cartItemId: line.id,
        itemId: line.itemId,
        itemName: line.item.itemName,
        requested: line.quantity,
        availableQuantity,
        insufficientStock: availableQuantity < line.quantity,
      });
    }

    const subtotal = (cart.items ?? []).reduce(
      (sum, line) => sum + line.unitPrice * line.quantity,
      0,
    );

    return {
      cart,
      subtotal,
      discountAmount: cart.discountAmount,
      totalAmount: Math.max(0, subtotal - cart.discountAmount),
      stockCheck,
      hasInsufficientStock: stockCheck.some((line) => line.insufficientStock),
    };
  }

  private async subtotalOf(em: EntityManager, cartId: string): Promise<number> {
    const row = await em
      .createQueryBuilder(CartItem, 'line')
      .select('COALESCE(SUM(line.unit_price * line.quantity), 0)', 'total')
      .where('line.cart_id = :cartId', { cartId })
      .andWhere('line.deleted_at IS NULL')
      .getRawOne<{ total: string }>();
    return Number(row?.total ?? 0);
  }

  private async assertEnoughStock(
    em: EntityManager,
    branchId: string,
    item: Item,
    quantity: number,
  ): Promise<void> {
    const available = await this.inventoryService.getAvailable(item.id, branchId, em);
    if (available < quantity) {
      throw new ConflictException(
        `"${item.itemName}" chỉ còn ${available} trong kho, không bán được ${quantity}`,
      );
    }
  }

  private async loadOpenCart(em: EntityManager, cartId: string): Promise<Cart> {
    const cart = await em.findOne(Cart, { where: { id: cartId } });
    if (!cart) {
      throw new NotFoundException('Không tìm thấy giỏ hàng');
    }
    if (cart.status !== CartStatus.OPEN) {
      throw new ConflictException(
        `Giỏ hàng đang ở trạng thái ${cart.status}, không sửa được nữa. Mở giỏ mới để bán tiếp.`,
      );
    }
    return cart;
  }

  private async loadSellableItem(em: EntityManager, itemId: string): Promise<Item> {
    const item = await em.findOne(Item, { where: { id: itemId } });
    if (!item) {
      throw new NotFoundException('Không tìm thấy mặt hàng');
    }
    if (!item.active) {
      throw new ConflictException(`"${item.itemName}" đã ngừng kinh doanh`);
    }
    if (!SELLABLE_ITEM_TYPES.includes(item.itemType)) {
      throw new BadRequestException(
        `"${item.itemName}" là ${item.itemType}, không bán qua quầy - dịch vụ và xét nghiệm ` +
          'đi vào hoá đơn khám của lịch hẹn.',
      );
    }
    return item;
  }

  private touch(em: EntityManager, cartId: string): Promise<unknown> {
    return em.update(Cart, { id: cartId }, { updatedAt: new Date() });
  }

  private lock(em: EntityManager, cartId: string): Promise<unknown> {
    return em.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cart:${cartId}`]);
  }
}
