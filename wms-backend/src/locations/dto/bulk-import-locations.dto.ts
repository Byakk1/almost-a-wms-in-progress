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

export class BulkLocationRowDto {
  @IsString()
  @MaxLength(64)
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  zone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  row?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(99999)
  col?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(99)
  floor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999)
  pickSeq?: number;

  @IsOptional()
  @IsIn(['PICK', 'STORAGE'])
  locationType?: 'PICK' | 'STORAGE';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minQty?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  maxQty?: number;

  @IsOptional()
  @IsIn(['EMPTY', 'DISABLED'])
  status?: 'EMPTY' | 'DISABLED';
}

export class BulkImportLocationsDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsIn(['CREATE_ONLY', 'UPSERT'])
  mode?: 'CREATE_ONLY' | 'UPSERT';

  @IsOptional()
  @IsString()
  @MaxLength(2_000_000)
  csvText?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BulkLocationRowDto)
  rows?: BulkLocationRowDto[];
}
