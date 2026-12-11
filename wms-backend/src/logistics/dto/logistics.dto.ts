import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export const ADAPTER_TYPES = ['SANDBOX', 'CUSTOM_WEBHOOK'] as const;

export class CreateCarrierProviderDto {
  @IsString()
  @IsNotEmpty({ message: '服务商编码不能为空' })
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: '服务商编码仅支持字母、数字、连字符和下划线' })
  code!: string;

  @IsString()
  @IsNotEmpty({ message: '服务商名称不能为空' })
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsIn(ADAPTER_TYPES)
  adapterType?: (typeof ADAPTER_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  returnAddressJson?: string;
}

export class UpdateCarrierProviderDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsIn(ADAPTER_TYPES)
  adapterType?: (typeof ADAPTER_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBaseUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  returnAddressJson?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateLogisticsProductDto {
  @IsString()
  @IsNotEmpty({ message: '所属服务商不能为空' })
  providerId!: string;

  @IsString()
  @IsNotEmpty({ message: '物流产品编码不能为空' })
  @MaxLength(48)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: '物流产品编码仅支持字母、数字、连字符和下划线' })
  code!: string;

  @IsString()
  @IsNotEmpty({ message: '物流产品名称不能为空' })
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  countryScope?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxWeightKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxLengthCm?: number;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  labelTemplateZpl?: string;
}

export class UpdateLogisticsProductDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  countryScope?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxWeightKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxLengthCm?: number;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  labelTemplateZpl?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
