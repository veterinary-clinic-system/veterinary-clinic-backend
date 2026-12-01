import { Permission } from '@/shared/common/enums/permission.enum';
import { Role } from '@/shared/common/enums/role.enum';

export interface AccessTokenPayload {
  sub: string;
  phone: string;
  role: Role;
  branchId: string | null;
}

export interface RefreshTokenPayload {
  sub: string;

  jti: string;
}

export interface AuthUserSummary {
  id: string;
  phone: string;
  email: string | null;
  fullName: string;
  avatarUrl: string;
  role: Role;
  branchId: string | null;
  active: boolean;
  permissions: Permission[];
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  user: AuthUserSummary;
}

export interface AuthRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}
