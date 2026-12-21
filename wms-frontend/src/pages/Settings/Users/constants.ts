// Labels for Prisma `enum Role`. Mirrors wms-backend/src/users/dto/user.dto.ts USER_ROLES — keep in sync.

export const ROLE_LABEL_MAP: Record<string, { en: string; zh: string }> = {
  SUPER_ADMIN: { en: 'Super Admin', zh: '超级管理员' },
  WAREHOUSE_ADMIN: { en: 'Warehouse Admin', zh: '仓库管理员' },
  OPERATOR: { en: 'Floor Operator', zh: '仓库操作员' },
  CUSTOMER_SERVICE: { en: 'Customer Service', zh: '客服' },
  FINANCE: { en: 'Finance', zh: '财务' },
  CUSTOMER: { en: 'Customer', zh: '客户' },
};

export const ROLE_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(ROLE_LABEL_MAP).map(([k, v]) => [k, v.zh]),
);

export const ROLE_COLOR: Record<string, string> = {
  SUPER_ADMIN: 'red',
  WAREHOUSE_ADMIN: 'volcano',
  OPERATOR: 'blue',
  CUSTOMER_SERVICE: 'cyan',
  FINANCE: 'gold',
  CUSTOMER: 'default',
};

export const ROLE_OPTIONS = Object.entries(ROLE_LABEL_MAP).map(([value, v]) => ({
  value,
  label: v.en,
  en: v.en,
  zh: v.zh,
}));
