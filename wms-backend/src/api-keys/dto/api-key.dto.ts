import { IsDateString, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export const ALLOWED_API_KEY_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
  'CUSTOMER',
] as const;

export type AllowedApiKeyRole = (typeof ALLOWED_API_KEY_ROLES)[number];

export class CreateApiKeyDto {
  @IsString()
  @IsNotEmpty({ message: '请填写密钥名称' })
  @MaxLength(80, { message: '密钥名称最长 80 字符' })
  name!: string;

  @IsIn(ALLOWED_API_KEY_ROLES, {
    message: '角色可选：SUPER_ADMIN / WAREHOUSE_ADMIN / OPERATOR / CUSTOMER_SERVICE / FINANCE / CUSTOMER',
  })
  role!: AllowedApiKeyRole;

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsDateString({}, { message: '过期时间格式无效' })
  expiresAt?: string;
}
