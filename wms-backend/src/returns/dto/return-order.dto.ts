import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateReturnItemDto {
  @IsString()
  @IsNotEmpty({ message: '请选择退货商品' })
  productId!: string;

  @Type(() => Number)
  @IsInt({ message: '预报退货数量必须为整数' })
  @Min(1, { message: '预报退货数量至少为 1' })
  expectedQty!: number;
}

export class CreateReturnOrderDto {
  @IsString()
  @IsNotEmpty({ message: '请选择仓库' })
  warehouseId!: string;

  @IsString()
  @IsNotEmpty({ message: '请选择客户' })
  customerId!: string;

  @IsOptional()
  @IsString()
  outboundOrderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  originalOrderNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  carrier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  trackingNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '请至少添加 1 条退货商品明细' })
  @ValidateNested({ each: true })
  @Type(() => CreateReturnItemDto)
  items!: CreateReturnItemDto[];
}

export class ReceiveReturnLineDto {
  @IsString()
  @IsNotEmpty({ message: '缺少退货明细 ID' })
  itemId!: string;

  @Type(() => Number)
  @IsInt({ message: '实收数量必须为整数' })
  @Min(0, { message: '实收数量不能为负数' })
  receivedQty!: number;
}

export class ReceiveReturnDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: '包裹总重必须为数字' })
  @Min(0.001, { message: '包裹总重必须大于 0 kg' })
  totalWeightKg?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '请填写实收明细' })
  @ValidateNested({ each: true })
  @Type(() => ReceiveReturnLineDto)
  items!: ReceiveReturnLineDto[];
}

export class InspectReturnLineDto {
  @IsString()
  @IsNotEmpty({ message: '缺少退货明细 ID' })
  itemId!: string;

  @Type(() => Number)
  @IsInt({ message: '良品数必须为整数' })
  @Min(0, { message: '良品数不能为负数' })
  goodQty!: number;

  @Type(() => Number)
  @IsInt({ message: '残品数必须为整数' })
  @Min(0, { message: '残品数不能为负数' })
  damagedQty!: number;

  @Type(() => Number)
  @IsInt({ message: '报废数必须为整数' })
  @Min(0, { message: '报废数不能为负数' })
  scrapQty!: number;

  @IsOptional()
  @IsString()
  goodLocationId?: string;

  @IsOptional()
  @IsString()
  damagedLocationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  gradeNote?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photoUrls?: string[];
}

export class InspectReturnDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;

  @IsOptional()
  @IsBoolean()
  requireDamagedPhoto?: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => InspectReturnLineDto)
  items?: InspectReturnLineDto[];
}
