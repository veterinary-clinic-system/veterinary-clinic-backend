import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/shared/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/shared/common/decorators/require-permissions.decorator';
import { Permission } from '@/shared/common/enums/permission.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import {
  ROLE_PERMISSIONS_RESOLVER,
  RolePermissionsResolver,
} from '@/shared/common/ports/role-permissions.port';
import { ProductsService } from '@/modules/catalog/application/products.service';
import {
  canViewCatalogCostPrice,
  omitCostPrice,
  omitCostPriceFromPage,
} from './catalog-cost-price.util';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { QueryProductsDto } from './dto/query-products.dto';

@ApiTags('catalog')
@Controller('catalog/products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    @Inject(ROLE_PERMISSIONS_RESOLVER)
    private readonly permissionsResolver: RolePermissionsResolver,
  ) {}

  @RequirePermissions(Permission.CATALOG_MANAGE)
  @Post()
  create(@Body() dto: CreateProductDto) {
    return this.productsService.create(dto);
  }

  @RequirePermissions(Permission.CATALOG_VIEW)
  @Get()
  async findAll(@Query() query: QueryProductsDto, @CurrentUser() actor?: AuthenticatedUser) {
    const includeCostPrice = await canViewCatalogCostPrice(this.permissionsResolver, actor);
    const effectiveQuery =
      !includeCostPrice && query.sortBy === 'costPrice' ? { ...query, sortBy: undefined } : query;
    const result = await this.productsService.findAll(effectiveQuery, { includeCostPrice });
    return includeCostPrice ? result : omitCostPriceFromPage(result);
  }

  @RequirePermissions(Permission.CATALOG_VIEW)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor?: AuthenticatedUser) {
    const includeCostPrice = await canViewCatalogCostPrice(this.permissionsResolver, actor);
    const result = await this.productsService.findOne(id);
    return includeCostPrice ? result : omitCostPrice(result);
  }

  @RequirePermissions(Permission.CATALOG_MANAGE)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateProductDto) {
    return this.productsService.update(id, dto);
  }
}
