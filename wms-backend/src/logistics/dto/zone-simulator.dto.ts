import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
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
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class SimulateOrderInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  orderRef?: string;

  @IsString()
  @IsNotEmpty({ message: '目的地邮编不能为空' })
  @MaxLength(30)
  destination!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  province?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  country?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.001, { message: '包裹重量必须大于 0 kg' })
  weightKg!: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  sku?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  productName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty?: number;
}

export class RunZoneSimulationDto {
  @IsIn(['HISTORICAL_ORDERS', 'CSV_UPLOAD'], {
    message: '数据源可选：HISTORICAL_ORDERS / CSV_UPLOAD',
  })
  sourceType!: 'HISTORICAL_ORDERS' | 'CSV_UPLOAD';

  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsString()
  @IsNotEmpty({ message: '请选择承运商' })
  @MaxLength(60)
  carrier!: string;

  @IsOptional()
  @IsIn(['SELL', 'COST'])
  cardRole?: 'SELL' | 'COST';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(7)
  @Max(365)
  lookbackDays?: number;

  @IsString()
  @IsNotEmpty({ message: '请选择基准单仓（baselineOrigin）' })
  @MaxLength(80)
  baselineOrigin!: string;

  @IsArray()
  @ArrayMinSize(2, { message: '多仓组合至少需要选择 2 个候选发货仓' })
  @ArrayMaxSize(12)
  @IsString({ each: true })
  candidateOrigins!: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  fuelRatePctOverride?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  extraTransferCost?: number;

  @IsOptional()
  @IsBoolean()
  saveReport?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => SimulateOrderInputDto)
  orders?: SimulateOrderInputDto[];
}
