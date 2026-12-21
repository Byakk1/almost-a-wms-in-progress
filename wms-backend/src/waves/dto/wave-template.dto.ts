import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateWaveTemplateDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsString()
  @IsNotEmpty({ message: '模板名称不能为空（name）' })
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsIn(['PICK_AND_PASS', 'BATCH_SOW'])
  strategy?: 'PICK_AND_PASS' | 'BATCH_SOW';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  carrier?: string | null;

  @IsOptional()
  @IsIn(['ALL', 'SINGLE_ITEM', 'MULTI_ITEM'])
  orderShape?: 'ALL' | 'SINGLE_ITEM' | 'MULTI_ITEM' | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platformChannel?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  maxOrders?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  cutoffHoursAhead?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  scheduleCron?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateWaveTemplateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) name?: string;
  @IsOptional() @IsIn(['PICK_AND_PASS', 'BATCH_SOW']) strategy?: 'PICK_AND_PASS' | 'BATCH_SOW';
  @IsOptional() @IsString() @MaxLength(80) carrier?: string | null;
  @IsOptional() @IsIn(['ALL', 'SINGLE_ITEM', 'MULTI_ITEM']) orderShape?: 'ALL' | 'SINGLE_ITEM' | 'MULTI_ITEM' | null;
  @IsOptional() @IsString() @MaxLength(40) platformChannel?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) maxOrders?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(168) cutoffHoursAhead?: number | null;
  @IsOptional() @IsString() @MaxLength(64) scheduleCron?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
