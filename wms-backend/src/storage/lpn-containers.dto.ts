import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export const LPN_CONTAINER_TYPES = ['PALLET', 'TRANSIT_CARTON'] as const;
export const LPN_STORAGE_TYPES = ['FBA', 'DROPSHIP'] as const;

export class CreateLpnContainerDto {
  @IsString()
  @IsNotEmpty({ message: '请选择所属仓库' })
  warehouseId!: string;

  @IsString()
  @IsNotEmpty({ message: '请选择所属货主' })
  customerId!: string;

  @IsOptional()
  @IsIn(LPN_CONTAINER_TYPES, { message: '容器类型可选：PALLET / TRANSIT_CARTON' })
  containerType?: (typeof LPN_CONTAINER_TYPES)[number];

  @IsOptional()
  @IsString()
  locationId?: string;

  @IsOptional()
  @IsString()
  fbaTransferId?: string;

  @IsOptional()
  @IsString()
  fbaOrderId?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1, { message: '长度必须 ≥ 1 cm' })
  lengthCm!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(1, { message: '宽度必须 ≥ 1 cm' })
  widthCm!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(1, { message: '高度必须 ≥ 1 cm' })
  heightCm!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0.1, { message: '毛重必须 > 0 kg' })
  grossWeightKg!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  boxCount?: number;

  @IsOptional()
  @IsIn(LPN_STORAGE_TYPES)
  storageType?: (typeof LPN_STORAGE_TYPES)[number];

  @IsOptional()
  @IsDateString()
  inboundDate?: string;

  @IsOptional()
  @IsBoolean()
  enforceAmazonHeightLimit?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

export class MoveLpnLocationDto {
  @IsString()
  @IsNotEmpty({ message: '请选择目标板位/库位' })
  locationId!: string;
}
