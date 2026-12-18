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
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const VAS_TYPES = [
  'FNSKU_RELABEL',
  'RMA_REFURBISH',
  'KITTING',
  'DEKITTING',
  'CARTON_RELABEL',
  'PHOTO_INSPECT',
] as const;

export const VAS_DIRECTIONS = ['CONSUME_SOURCE', 'PRODUCE_TARGET'] as const;
export const VAS_FROM_STATUSES = ['QUALIFIED', 'DAMAGED', 'PENDING_CHECK'] as const;

export class CreateVasLineDto {
  @IsIn(VAS_DIRECTIONS, { message: '方向可选：CONSUME_SOURCE / PRODUCE_TARGET' })
  direction!: (typeof VAS_DIRECTIONS)[number];

  @IsString()
  @IsNotEmpty({ message: '请选择商品 productId' })
  productId!: string;

  @IsOptional()
  @IsString()
  inventoryId?: string;

  @IsOptional()
  @IsIn(VAS_FROM_STATUSES, { message: '源库存状态可选：QUALIFIED / DAMAGED / PENDING_CHECK' })
  fromInventoryStatus?: (typeof VAS_FROM_STATUSES)[number];

  @IsOptional()
  @IsString()
  targetLocationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  newFnsku?: string;

  @Type(() => Number)
  @IsInt()
  @Min(1, { message: '计划数量必须 ≥ 1' })
  plannedQty!: number;
}

export class CreateVasFeeItemDto {
  @IsString()
  @IsNotEmpty({ message: '费用项编码不能为空' })
  @MaxLength(64)
  itemCode!: string;

  @IsString()
  @IsNotEmpty({ message: '费用名称不能为空' })
  @MaxLength(120)
  feeName!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  qty!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitPrice!: number;

  @IsOptional()
  @IsBoolean()
  billable?: boolean;
}

export class CreateVasWorkOrderDto {
  @IsOptional()
  @IsString()
  customerId?: string;

  @IsString()
  @IsNotEmpty({ message: '请选择仓库 warehouseId' })
  warehouseId!: string;

  @IsIn(VAS_TYPES, { message: `工单类型可选：${VAS_TYPES.join(' / ')}` })
  vasType!: (typeof VAS_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(40)
  sourceRefType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  sourceRefId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: 'VAS 工单至少包含 1 条作业明细' })
  @ValidateNested({ each: true })
  @Type(() => CreateVasLineDto)
  lines!: CreateVasLineDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateVasFeeItemDto)
  feeItems?: CreateVasFeeItemDto[];
}

export class QuoteVasDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  quotedAmount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateVasFeeItemDto)
  feeItems?: CreateVasFeeItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

export class VasLineProgressDto {
  @IsString()
  @IsNotEmpty()
  lineId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  completedQty!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  scrapQty?: number;

  @IsOptional()
  @IsString()
  targetLocationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  newFnsku?: string;
}

export class SubmitVasQcDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  laborMinutes?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  evidencePhotos?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VasLineProgressDto)
  lineProgress?: VasLineProgressDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateVasFeeItemDto)
  extraFees?: CreateVasFeeItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(400)
  remark?: string;
}

export class RejectVasQcDto {
  @IsString()
  @IsNotEmpty({ message: '请填写质检驳回原因' })
  @MaxLength(300)
  reason!: string;
}

export class CancelVasDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
