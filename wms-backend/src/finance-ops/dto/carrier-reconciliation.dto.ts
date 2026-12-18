import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ImportCarrierBillLineDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  rowNo?: number;

  @IsString()
  @IsNotEmpty({ message: '运单号不能为空' })
  @MaxLength(120)
  trackingNo!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  carrierBilledWtKg?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  carrierDimensionsRaw?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  carrierBaseCost?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  carrierFuelCost?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  carrierSurchargesCost?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  carrierSurchargeCodes?: string;

  @Type(() => Number)
  @IsNumber({}, { message: '承运商实扣总成本必须为数字' })
  @Min(0)
  carrierTotalCost!: number;

  @IsOptional()
  @IsObject()
  rawRow?: Record<string, unknown>;
}

export class ImportCarrierBillDto {
  @IsString()
  @IsNotEmpty({ message: '请选择承运商' })
  @MaxLength(60)
  carrier!: string;

  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: '账期格式必须为 YYYY-MM' })
  billingPeriod!: string;

  @IsString()
  @IsNotEmpty({ message: '文件名不能为空' })
  @MaxLength(200)
  fileName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(200)
  surchargeMarkupPct?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(50)
  dimWeightToleranceKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1000)
  costOverbillTolerance?: number;

  @IsOptional()
  @IsObject()
  columnMapping?: Record<string, string>;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  remark?: string;

  @IsArray()
  @ArrayMinSize(1, { message: '至少需要导入 1 条承运商账单明细' })
  @ArrayMaxSize(5000, { message: '单次最多导入 5000 条明细' })
  @ValidateNested({ each: true })
  @Type(() => ImportCarrierBillLineDto)
  lines!: ImportCarrierBillLineDto[];
}

export class GenerateClawbackItemDto {
  @IsString()
  @IsNotEmpty()
  lineId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01, { message: '追补金额必须大于 0' })
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsBoolean()
  taxable?: boolean;
}

export class GenerateClawbacksDto {
  @IsArray()
  @ArrayMinSize(1, { message: '请至少选择 1 条差异明细生成追补单' })
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => GenerateClawbackItemDto)
  items!: GenerateClawbackItemDto[];

  @IsOptional()
  @IsDateString()
  chargeDate?: string;
}
