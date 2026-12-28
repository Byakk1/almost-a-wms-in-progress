import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateCustomerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  customerCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  contactName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsIn(['NORMAL', 'VIP', 'VVIP'])
  level?: 'NORMAL' | 'VIP' | 'VVIP';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  settlementType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  creditLimit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  billingCurrency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customDimDivisor?: number | null;

  @IsOptional()
  @IsBoolean()
  enforcePrepaidHold?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minMonthlyCharge?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  freeStorageDays?: number | null;

  @IsOptional()
  @IsIn(['en-US', 'zh-CN'])
  invoiceLocale?: 'en-US' | 'zh-CN';

  @IsOptional()
  @IsString()
  salesOwnerId?: string;

  @IsOptional()
  @IsString()
  departmentId?: string;
}

export class UpdateCustomerDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  contactName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @IsOptional()
  @IsIn(['NORMAL', 'VIP', 'VVIP'])
  level?: 'NORMAL' | 'VIP' | 'VVIP';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  settlementType?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  creditLimit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  billingCurrency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  customDimDivisor?: number | null;

  @IsOptional()
  @IsBoolean()
  enforcePrepaidHold?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minMonthlyCharge?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  freeStorageDays?: number | null;

  @IsOptional()
  @IsIn(['en-US', 'zh-CN'])
  invoiceLocale?: 'en-US' | 'zh-CN';

  @IsOptional()
  @IsString()
  salesOwnerId?: string | null;

  @IsOptional()
  @IsString()
  departmentId?: string | null;
}

export class ChangeCustomerStatusDto {
  @IsIn(['ACTIVE', 'INACTIVE'])
  status!: 'ACTIVE' | 'INACTIVE';
}
