import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class AutoWaveDto {
  @IsString()
  @IsNotEmpty({ message: '请选择仓库' })
  warehouseId!: string;

  @IsOptional()
  @IsIn(['PICK_AND_PASS', 'BATCH_SOW'])
  strategy?: 'PICK_AND_PASS' | 'BATCH_SOW';

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsOptional()
  @IsIn(['ALL', 'SINGLE_ITEM', 'MULTI_ITEM'])
  orderShape?: 'ALL' | 'SINGLE_ITEM' | 'MULTI_ITEM';

  @IsOptional()
  @IsDateString({}, { message: '截单时间格式无效' })
  cutoffBefore?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: '每波最大单数必须为整数' })
  @Min(1)
  @Max(200)
  maxOrdersPerWave?: number;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
