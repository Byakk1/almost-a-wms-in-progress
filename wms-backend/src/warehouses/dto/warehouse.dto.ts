import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateWarehouseDto {
  @IsString()
  @IsNotEmpty({ message: '仓库编码不能为空' })
  @MaxLength(32)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: '仓库编码仅支持字母、数字、连字符和下划线' })
  code!: string;

  @IsString()
  @IsNotEmpty({ message: '仓库名称不能为空' })
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  pickupAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @IsIn(['METRIC', 'IMPERIAL'], { message: '度量衡仅支持 METRIC / IMPERIAL' })
  unitSystem?: 'METRIC' | 'IMPERIAL';
}

export class UpdateWarehouseDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: '仓库名称不能为空' })
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  pickupAddress?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @IsIn(['METRIC', 'IMPERIAL'], { message: '度量衡仅支持 METRIC / IMPERIAL' })
  unitSystem?: 'METRIC' | 'IMPERIAL';
}

export class ToggleWarehouseStatusDto {
  @IsBoolean()
  isActive!: boolean;
}
