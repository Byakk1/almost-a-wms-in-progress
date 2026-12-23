import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class OpeningStockRowDto {
  @IsString()
  @MaxLength(128)
  sku!: string;

  @IsString()
  @MaxLength(64)
  locationCode!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  qty!: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  batchNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  expiryDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  customerCode?: string;

  @IsOptional()
  @IsIn(['QUALIFIED', 'DAMAGED', 'PENDING_CHECK'])
  inventoryStatus?: 'QUALIFIED' | 'DAMAGED' | 'PENDING_CHECK';

  @IsOptional()
  @IsIn(['DROPSHIP', 'FBA'])
  storageType?: 'DROPSHIP' | 'FBA';

  @IsOptional()
  @IsString()
  @MaxLength(32)
  unit?: string;
}

export class BulkImportOpeningStockDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsBoolean()
  allowPartial?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  referenceNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  csvText?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OpeningStockRowDto)
  rows?: OpeningStockRowDto[];
}
