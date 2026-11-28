import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';

export const ROLE_PERMISSIONS_RESOLVER = Symbol('ROLE_PERMISSIONS_RESOLVER');

export interface RolePermissionsResolver {
  getPermissionsForRole(role: Role): Promise<Set<Permission>>;
}
