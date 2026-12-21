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
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateStockCountDto {
  @IsString({ message: '请选择仓库（warehouseId）' })
  @IsNotEmpty({ message: '请选择仓库（warehouseId）' })
  warehouseId!: string;

  @IsIn(['FULL', 'CYCLE', 'SPOT'], { message: '盘点类型须为 FULL / CYCLE / SPOT' })
  type!: 'FULL' | 'CYCLE' | 'SPOT';

  @IsOptional()
  @IsBoolean()
  blind?: boolean;

  @IsOptional()
  @IsBoolean()
  isOpening?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: '审批阈值必须为数字（thresholdPct）' })
  @Min(0)
  @Max(100)
  thresholdPct?: number;

  @IsOptional()
  @IsString()
  zone?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  locationIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  productIds?: string[];

  @IsOptional()
  @IsString()
  scopeNote?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class SubmitCountLineDto {
  @IsString({ message: '缺少盘点明细 ID（lineId）' })
  @IsNotEmpty({ message: '缺少盘点明细 ID（lineId）' })
  lineId!: string;

  @Type(() => Number)
  @IsInt({ message: '实盘数量必须为非负整数（countedQty）' })
  @Min(0, { message: '实盘数量不能为负（countedQty）' })
  countedQty!: number;

  @IsOptional()
  @IsString()
  batchNo?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

export class SubmitCountBatchDto {
  @IsArray({ message: '请提供盘点明细列表（items）' })
  @ArrayMinSize(1, { message: '请至少提交 1 条盘点结果' })
  @ValidateNested({ each: true })
  @Type(() => SubmitCountLineDto)
  items!: SubmitCountLineDto[];
}

export class RequestRecountDto {
  @IsArray({ message: '请选择需要复盘的明细行（lineIds）' })
  @ArrayMinSize(1, { message: '请至少选择 1 条需复盘的明细' })
  @IsString({ each: true })
  lineIds!: string[];

  @IsOptional()
  @IsString()
  reason?: string;
}

export class ApproveStockCountDto {
  @IsOptional()
  @IsString()
  remark?: string;
}

export class PdaBlindCountDto {
  @IsString({ message: '库位编码不能为空（locationCode）' })
  @IsNotEmpty({ message: '库位编码不能为空（locationCode）' })
  locationCode!: string;

  @IsString({ message: '商品 SKU 不能为空（sku）' })
  @IsNotEmpty({ message: '商品 SKU 不能为空（sku）' })
  sku!: string;

  @Type(() => Number)
  @IsInt({ message: '实盘数量必须为非负整数（countedQty）' })
  @Min(0, { message: '实盘数量不能为负（countedQty）' })
  countedQty!: number;

  @IsOptional()
  @IsString()
  batchNo?: string;

  @IsOptional()
  @IsString()
  note?: string;
}
