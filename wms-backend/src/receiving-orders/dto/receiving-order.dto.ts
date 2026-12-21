import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateReceivingItemDto {
  @IsString()
  @IsNotEmpty({ message: 'productId 不能为空' })
  productId!: string;

  @IsInt({ message: '预期数量必须为整数（expectedQty）' })
  @Min(1, { message: '预期数量必须大于 0（expectedQty）' })
  expectedQty!: number;
}

export class CreateReceivingOrderDto {
  @IsString()
  @IsNotEmpty({ message: 'customerId 不能为空' })
  customerId!: string;

  @IsString()
  @IsNotEmpty({ message: 'warehouseId 不能为空' })
  warehouseId!: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;

  @IsInt({ message: '预期总数量必须为整数（expectedQuantity）' })
  @Min(1, { message: '预期总数量必须大于 0（expectedQuantity）' })
  expectedQuantity!: number;

  @IsOptional()
  @IsString()
  storageType?: string;

  @IsOptional()
  @IsBoolean()
  blindReceipt?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  containerNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sealNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  externalAsnNo?: string;

  @IsOptional()
  @IsIn([
    'PARCEL',
    'PALLETIZED',
    'CONTAINER_20GP_FLOOR',
    'CONTAINER_40HQ_FLOOR',
    'CONTAINER_45HQ_FLOOR',
    'CONTAINER_PALLETIZED',
  ])
  arrivalType?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  palletCount?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  cartonCount?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateReceivingItemDto)
  items?: CreateReceivingItemDto[];
}

export class ReceiveScanDto {
  @IsString()
  @IsNotEmpty({ message: 'SKU 不能为空' })
  sku!: string;

  @IsInt({ message: '收货数量必须为正整数' })
  @Min(1, { message: '收货数量必须为正整数' })
  qty!: number;

  @IsOptional()
  @IsString()
  locationId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  serialNos?: string[];

  @IsOptional()
  @IsBoolean()
  allowOverReceipt?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  lotNo?: string;

  @IsOptional()
  @IsDateString({}, { message: '效期格式必须为 ISO 日期（YYYY-MM-DD）' })
  expiryDate?: string;

  @IsOptional()
  @IsIn(['GOOD', 'DAMAGED'], { message: '货况 condition 仅支持 GOOD / DAMAGED' })
  condition?: 'GOOD' | 'DAMAGED';

  @IsOptional()
  @IsBoolean()
  allowUnplanned?: boolean;
}

export class ReceivingExceptionDto {
  @IsString()
  @IsNotEmpty({ message: '异常原因不能为空' })
  reason!: string;
}
