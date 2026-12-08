import { SetMetadata } from '@nestjs/common';

export type UserRole =
  | 'SUPER_ADMIN'
  | 'WAREHOUSE_ADMIN'
  | 'OPERATOR'
  | 'CUSTOMER_SERVICE'
  | 'FINANCE'
  | 'CUSTOMER';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
