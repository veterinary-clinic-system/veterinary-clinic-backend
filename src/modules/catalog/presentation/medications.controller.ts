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
import { MedicationsService } from '@/modules/catalog/application/medications.service';
import {
  canViewCatalogCostPrice,
  omitCostPrice,
  omitCostPriceFromPage,
} from './catalog-cost-price.util';
import { CreateMedicationDto } from './dto/create-medication.dto';
import { UpdateMedicationDto } from './dto/update-medication.dto';
import { QueryCatalogEntryDto } from './dto/query-catalog-entry.dto';

@ApiTags('catalog')
@Controller('catalog/medications')
export class MedicationsController {
  constructor(
    private readonly medicationsService: MedicationsService,
    @Inject(ROLE_PERMISSIONS_RESOLVER)
    private readonly permissionsResolver: RolePermissionsResolver,
  ) {}

  @RequirePermissions(Permission.CATALOG_MANAGE)
  @Post()
  create(@Body() dto: CreateMedicationDto) {
    return this.medicationsService.create(dto);
  }

  @RequirePermissions(Permission.CATALOG_VIEW)
  @Get()
  async findAll(@Query() query: QueryCatalogEntryDto, @CurrentUser() actor?: AuthenticatedUser) {
    const includeCostPrice = await canViewCatalogCostPrice(this.permissionsResolver, actor);
    const effectiveQuery =
      !includeCostPrice && query.sortBy === 'costPrice' ? { ...query, sortBy: undefined } : query;
    const result = await this.medicationsService.findAll(effectiveQuery);
    return includeCostPrice ? result : omitCostPriceFromPage(result);
  }

  @RequirePermissions(Permission.CATALOG_VIEW)
  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor?: AuthenticatedUser) {
    const includeCostPrice = await canViewCatalogCostPrice(this.permissionsResolver, actor);
    const result = await this.medicationsService.findOne(id);
    return includeCostPrice ? result : omitCostPrice(result);
  }

  @RequirePermissions(Permission.CATALOG_MANAGE)
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMedicationDto) {
    return this.medicationsService.update(id, dto);
  }
}
