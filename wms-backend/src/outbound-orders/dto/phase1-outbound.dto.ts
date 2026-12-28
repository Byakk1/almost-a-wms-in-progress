import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class UpdateOrderWeightDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0.001, { message: '实重必须大于 0' })
  actualWeightKg!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  billingWeightKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  lengthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  widthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  heightCm?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class BatchWeightRowDto {
  @IsOptional()
  @IsString()
  orderId?: string;

  @IsOptional()
  @IsString()
  orderNo?: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  actualWeightKg!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  billingWeightKg?: number;
}

export class BatchUpdateWeightDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => BatchWeightRowDto)
  rows!: BatchWeightRowDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export const LABEL_FORMATS = ['PDF', 'ZPL', 'PNG'] as const;

export class UploadOrderLabelDto {
  @IsIn(LABEL_FORMATS, { message: `面单格式必须是 ${LABEL_FORMATS.join(' / ')}` })
  format!: (typeof LABEL_FORMATS)[number];

  @IsString()
  @IsNotEmpty({ message: '文件名不能为空' })
  @MaxLength(200)
  fileName!: string;

  @IsString()
  @IsNotEmpty({ message: '面单内容不能为空' })
  contentBase64!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNo?: string;
}

export class BatchSignoutRowDto {
  @IsOptional()
  @IsString()
  orderNo?: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;
}

export class BatchSignoutDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => BatchSignoutRowDto)
  rows!: BatchSignoutRowDto[];
}

export class PackBySkuScanDto {
  @IsString()
  @IsNotEmpty({ message: '请扫描 SKU 或条码' })
  @MaxLength(120)
  skuOrBarcode!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  weightKg?: number;

  /** PRD-403: Optional locked USB scale reading (kg) for server-side under-weighing anti-cheat. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  scaleWeightKg?: number;
}

export class AssignPlatformBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  orderIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  platformCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  platformBatchNo?: string;
}

export class InitSortWallDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  wallCode?: string;
}

export class ScanSortWallDto {
  @IsString()
  @IsNotEmpty({ message: '请扫描商品 SKU 或条码' })
  @MaxLength(120)
  skuOrBarcode!: string;
}
