import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class PackagingConsumptionItemDto {
  @IsString()
  @IsNotEmpty()
  materialId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  qty!: number;
}

export class PackingParcelItemDto {
  @IsOptional()
  @IsString()
  outboundItemId?: string;

  @IsString()
  @IsNotEmpty()
  productId!: string;

  @Type(() => Number)
  @IsInt({ message: '装箱商品数量必须为整数' })
  @Min(1, { message: '装箱商品数量必须 ≥ 1' })
  qty!: number;
}

export class PackingParcelDto {
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: '包裹重量必须是数字，最多 3 位小数（kg）' })
  @IsPositive({ message: '包裹重量必须大于 0（kg）' })
  actualWeightKg!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '长度最多 1 位小数（cm）' })
  @IsPositive({ message: '长度必须大于 0（cm）' })
  lengthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '宽度最多 1 位小数（cm）' })
  @IsPositive({ message: '宽度必须大于 0（cm）' })
  widthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '高度最多 1 位小数（cm）' })
  @IsPositive({ message: '高度必须大于 0（cm）' })
  heightCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '件数必须为整数' })
  @Min(1, { message: '件数必须 ≥ 1' })
  pieces?: number;

  /** PRD-406: Optional per-parcel carrier tracking number (preserved during ship()). */
  @IsOptional()
  @IsString()
  trackingNo?: string;

  /** PRD-406: Optional per-parcel OrderLabel ID binding. */
  @IsOptional()
  @IsString()
  orderLabelId?: string;

  /** PRD-406: Optional per-parcel SKU contents persisted into BoxItem. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PackingParcelItemDto)
  items?: PackingParcelItemDto[];
}

/**
 * Body for POST /outbound-orders/:id/complete-packing — supports either a single
 * sealed parcel (`actualWeightKg` + optional dimensions) or multiple parcels (`packages[]`).
 * "All three dimensions or none" and "packages[] or top-level weight" are also enforced
 * in the service because E2E scripts invoke the service directly without ValidationPipe.
 */
export class CompletePackingDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: '包裹重量必须是数字，最多 3 位小数（kg）' })
  @IsPositive({ message: '包裹重量必须大于 0（kg）' })
  actualWeightKg?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '长度最多 1 位小数（cm）' })
  @IsPositive({ message: '长度必须大于 0（cm）' })
  lengthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '宽度最多 1 位小数（cm）' })
  @IsPositive({ message: '宽度必须大于 0（cm）' })
  widthCm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: '高度最多 1 位小数（cm）' })
  @IsPositive({ message: '高度必须大于 0（cm）' })
  heightCm?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: '请至少填写 1 个包裹' })
  @ValidateNested({ each: true })
  @Type(() => PackingParcelDto)
  packages?: PackingParcelDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PackagingConsumptionItemDto)
  packagingMaterials?: PackagingConsumptionItemDto[];

  /** PRD-403: Optional locked USB scale reading (kg) for server-side under-weighing anti-cheat. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 3 }, { message: '电子秤锁定重量最多 3 位小数（kg）' })
  @IsPositive({ message: '电子秤锁定重量必须大于 0（kg）' })
  scaleWeightKg?: number;
}
