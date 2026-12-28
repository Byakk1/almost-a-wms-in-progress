import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SplitOrderItemDto {
  @IsString()
  @IsNotEmpty()
  productId!: string;

  @Type(() => Number)
  @IsInt({ message: '拆单数量必须为正整数' })
  @Min(1, { message: '拆单数量必须 ≥ 1' })
  qty!: number;
}

export class SplitOrderGroupDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '每个子单至少包含 1 行商品' })
  @ValidateNested({ each: true })
  @Type(() => SplitOrderItemDto)
  items!: SplitOrderItemDto[];
}

export class SplitOutboundOrderDto {
  @IsIn(['MANUAL', 'PARTIAL_STOCK'], { message: '拆单模式仅支持 MANUAL 或 PARTIAL_STOCK' })
  mode!: 'MANUAL' | 'PARTIAL_STOCK';

  @IsOptional()
  @IsArray()
  @ArrayMinSize(2, { message: '手动拆单至少需要拆分为 2 个子单' })
  @ValidateNested({ each: true })
  @Type(() => SplitOrderGroupDto)
  groups?: SplitOrderGroupDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class MergeOutboundOrdersDto {
  @IsArray()
  @ArrayMinSize(2, { message: '合单至少需要选择 2 张出库单' })
  @IsString({ each: true })
  orderIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

  @IsOptional()
  @IsBoolean()
  allowDifferentAddress?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class SimulateCartonizationItemDto {
  @IsString()
  @IsNotEmpty()
  sku!: string;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  lengthCm!: number;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  widthCm!: number;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  heightCm!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  weightKg!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty!: number;

  @IsOptional()
  @IsBoolean()
  uprightOnly?: boolean;
}

export class SimulateCartonizationDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SimulateCartonizationItemDto)
  items!: SimulateCartonizationItemDto[];
}
