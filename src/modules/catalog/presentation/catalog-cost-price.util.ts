import { PaginatedResultDto } from '@/shared/common/dto/paginated-result.dto';
import { Permission } from '@/shared/common/enums/permission.enum';
import { AuthenticatedUser } from '@/shared/common/interfaces/authenticated-user.interface';
import { RolePermissionsResolver } from '@/shared/common/ports/role-permissions.port';

export async function canViewCatalogCostPrice(
  permissionsResolver: RolePermissionsResolver,
  actor?: AuthenticatedUser,
): Promise<boolean> {
  if (!actor) {
    return false;
  }
  const granted = await permissionsResolver.getPermissionsForRole(actor.role);
  return granted.has(Permission.CATALOG_MANAGE) || granted.has(Permission.INVENTORY_IMPORT);
}

export function omitCostPrice<T extends { costPrice?: number }>(entity: T): Omit<T, 'costPrice'> {
  const sanitized = { ...entity };
  delete sanitized.costPrice;
  return sanitized;
}

export function omitCostPriceFromPage<T extends { costPrice?: number }>(
  page: PaginatedResultDto<T>,
): PaginatedResultDto<Omit<T, 'costPrice'>> {
  return new PaginatedResultDto(
    page.data.map((entry) => omitCostPrice(entry)),
    page.total,
    page.page,
    page.limit,
  );
}
