import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateWarehouseZoneDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(32) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional()
  @IsIn(['RECEIVING', 'STORAGE', 'PICK', 'TRANSIT', 'RETURNS', 'FBA', 'QUARANTINE'])
  zoneType?: string;
  @IsOptional()
  @IsIn(['AMBIENT', 'COLD', 'FROZEN'])
  temperatureType?: string;
  @IsOptional() @IsString() @MaxLength(255) remark?: string;
}

export class UpdateWarehouseZoneDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional()
  @IsIn(['RECEIVING', 'STORAGE', 'PICK', 'TRANSIT', 'RETURNS', 'FBA', 'QUARANTINE'])
  zoneType?: string;
  @IsOptional() @IsIn(['AMBIENT', 'COLD', 'FROZEN']) temperatureType?: string;
  @IsOptional() @IsString() @MaxLength(255) remark?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateLocationTypeDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(32) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) lengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) widthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) heightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxVolumeCbm?: number;
  @IsOptional() @IsBoolean() allowMixedSku?: boolean;
}

export class UpdateLocationTypeDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) lengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) widthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) heightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxVolumeCbm?: number;
  @IsOptional() @IsBoolean() allowMixedSku?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreatePackagingMaterialDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(40) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional() @IsIn(['CARTON', 'BAG', 'TAPE', 'FILLER', 'PALLET']) category?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) lengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) widthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) heightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerLengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerWidthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerHeightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) maxWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) tareWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) unitPrice?: number;
  @IsOptional() @IsString() @MaxLength(8) currency?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) stockQty?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) safetyStock?: number;
}

export class UpdatePackagingMaterialDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsIn(['CARTON', 'BAG', 'TAPE', 'FILLER', 'PALLET']) category?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) lengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) widthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) heightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerLengthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerWidthCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) innerHeightCm?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) maxWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) tareWeightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) unitPrice?: number;
  @IsOptional() @IsString() @MaxLength(8) currency?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) safetyStock?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class RestockPackagingDto {
  @Type(() => Number) @IsInt() @Min(1) qty!: number;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
}

export class ConsumePackagingDto {
  @IsString() @IsNotEmpty() materialId!: string;
  @IsString() @IsNotEmpty() customerId!: string;
  @IsOptional() @IsString() outboundOrderId?: string;
  @IsOptional() @IsString() orderNo?: string;
  @Type(() => Number) @IsInt() @Min(1) qty!: number;
  @IsOptional() @IsBoolean() billable?: boolean;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
}

export class CreatePickCartDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() @MaxLength(32) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) name!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) slotCount?: number;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
}

export class UpdatePickCartDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) slotCount?: number;
  @IsOptional() @IsIn(['IDLE', 'IN_USE', 'MAINTENANCE']) status?: string;
  @IsOptional() @IsString() currentWaveId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) remark?: string;
}
