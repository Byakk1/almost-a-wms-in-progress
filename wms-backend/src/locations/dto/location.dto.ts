import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import type { LocationStatus } from '@prisma/client';

const LOCATION_STATUSES: LocationStatus[] = ['EMPTY', 'OCCUPIED', 'RESERVED', 'DISABLED'];

export class CreateLocationDto {
  @IsString({ message: '库位编码不能为空（code）' })
  @IsNotEmpty({ message: '库位编码不能为空（code）' })
  @MaxLength(64)
  code!: string;

  @IsString({ message: '仓库不能为空（warehouseId）' })
  @IsNotEmpty({ message: '仓库不能为空（warehouseId）' })
  warehouseId!: string;

  @IsString({ message: '库区不能为空（zone）' })
  @IsNotEmpty({ message: '库区不能为空（zone）' })
  @MaxLength(32)
  zone!: string;

  @IsString({ message: '排号不能为空（row）' })
  @IsNotEmpty({ message: '排号不能为空（row）' })
  @MaxLength(32)
  row!: string;

  @Type(() => Number)
  @IsInt({ message: '列号必须为正整数（col）' })
  @Min(1, { message: '列号必须 ≥ 1（col）' })
  col!: number;

  @Type(() => Number)
  @IsInt({ message: '层号必须为正整数（floor）' })
  @Min(1, { message: '层号必须 ≥ 1（floor）' })
  floor!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '拣货顺序号必须为正整数（pickSeq）' })
  @Min(1, { message: '拣货顺序号必须 ≥ 1（pickSeq）' })
  pickSeq?: number;

  @IsOptional()
  @IsIn(LOCATION_STATUSES, { message: '库位状态无效（status）' })
  status?: LocationStatus;

  @IsOptional()
  @IsIn(['PICK', 'STORAGE'], { message: '库位类型必须为 PICK 或 STORAGE' })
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
  @IsString()
  @MaxLength(64)
  dedicatedCustomerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  dedicatedProductId?: string | null;
}

export class UpdateLocationDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: '库位编码不能为空（code）' })
  @MaxLength(64)
  code?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: '库区不能为空（zone）' })
  @MaxLength(32)
  zone?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: '排号不能为空（row）' })
  @MaxLength(32)
  row?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '列号必须为正整数（col）' })
  @Min(1, { message: '列号必须 ≥ 1（col）' })
  col?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '层号必须为正整数（floor）' })
  @Min(1, { message: '层号必须 ≥ 1（floor）' })
  floor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '拣货顺序号必须为正整数（pickSeq）' })
  @Min(1, { message: '拣货顺序号必须 ≥ 1（pickSeq）' })
  pickSeq?: number;

  @IsOptional()
  @IsIn(LOCATION_STATUSES, { message: '库位状态无效（status）' })
  status?: LocationStatus;

  @IsOptional()
  @IsIn(['PICK', 'STORAGE'], { message: '库位类型必须为 PICK 或 STORAGE' })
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
  @IsString()
  @MaxLength(64)
  dedicatedCustomerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  dedicatedProductId?: string | null;
}
