import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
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
}

export class ReceivingExceptionDto {
  @IsString()
  @IsNotEmpty({ message: '异常原因不能为空' })
  reason!: string;
}
