import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CustomBarcodeItemDto {
  @IsString()
  @MaxLength(80)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  subtitle?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  copies?: number;
}

export class GenerateBarcodeBatchDto {
  @IsIn(['LOCATION', 'SKU', 'CUSTOM'])
  targetType!: 'LOCATION' | 'SKU' | 'CUSTOM';

  @IsIn(['PDF_4X6', 'PDF_A4_GRID', 'ZPL'])
  format!: 'PDF_4X6' | 'PDF_A4_GRID' | 'ZPL';

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  ids?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  copies?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CustomBarcodeItemDto)
  items?: CustomBarcodeItemDto[];
}
