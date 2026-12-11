import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// ─── FC Addresses & Logistics Products & Fee Rules ────────────────────

export class UpsertFcAddressDto {
  @IsString() @IsNotEmpty() @MaxLength(16) fcCode!: string;
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) provinceState!: string;
  @IsString() @IsNotEmpty() @MaxLength(80) city!: string;
  @IsString() @IsNotEmpty() @MaxLength(24) postalCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(240) addressLine1!: string;
  @IsOptional() @IsString() @MaxLength(16) region?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateFbaProductDto {
  @IsString() @IsNotEmpty() @MaxLength(40) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsOptional() @IsIn(['TRUCK', 'EXPRESS', 'SEA', 'AIR']) transportMode?: string;
  @IsOptional() @IsString() @MaxLength(80) countryScope?: string;
  @IsOptional() @IsString() @MaxLength(80) carrierName?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) estimatedDays?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxBoxWeightKg?: number;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;
}

export class UpdateFbaProductDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsIn(['TRUCK', 'EXPRESS', 'SEA', 'AIR']) transportMode?: string;
  @IsOptional() @IsString() @MaxLength(80) countryScope?: string;
  @IsOptional() @IsString() @MaxLength(80) carrierName?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) estimatedDays?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxBoxWeightKg?: number;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpsertFbaFeeRuleDto {
  @IsString() @IsNotEmpty() @MaxLength(40) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsOptional()
  @IsIn(['LABEL_FNSKU', 'LABEL_CARTON', 'REPACK', 'REMEASURE', 'PALLETIZE', 'UNLOAD', 'OTHER'])
  feeCategory?: string;
  @IsOptional() @IsIn(['PER_UNIT', 'PER_BOX', 'PER_PALLET', 'PER_ORDER']) unitType?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) unitPrice!: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateFbaChargeDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() customerId!: string;
  @IsOptional() @IsString() fbaOrderId?: string;
  @IsOptional() @IsString() fbaTransferId?: string;
  @IsOptional() @IsString() @MaxLength(64) refNo?: string;
  @IsOptional() @IsString() @MaxLength(40) feeRuleCode?: string;
  @IsOptional() @IsString() @MaxLength(120) feeName?: string;
  @Type(() => Number) @IsInt() @Min(1) qty!: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) unitPrice?: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @IsBoolean() billable?: boolean;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;
}

// ─── FBA Orders ───────────────────────────────────────────────────────

export class CreateFbaOrderItemDto {
  @IsString() @IsNotEmpty() productId!: string;
  @IsOptional() @IsString() @MaxLength(40) fnsku?: string;
  @Type(() => Number) @IsInt() @Min(1) requiredQty!: number;
}

export class CreateFbaOrderDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() customerId!: string;
  @IsString() @IsNotEmpty() @MaxLength(16) fcCode!: string;
  @IsOptional() @IsString() @MaxLength(64) amazonShipmentId?: string;
  @IsOptional() @IsString() @MaxLength(64) referenceId?: string;
  @IsOptional() @IsString() @MaxLength(40) logisticsProductCode?: string;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateFbaOrderItemDto)
  items!: CreateFbaOrderItemDto[];
}

export class PickFbaOrderDto {
  @IsOptional() @IsString() sku?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) qty?: number;
  /** When true, marks all remaining requiredQty on every item as picked */
  @IsOptional() @IsBoolean() completeAll?: boolean;
}

export class CreateFbaCartonDto {
  @IsOptional() @IsString() @MaxLength(64) boxLabelCode?: string;
  @Type(() => Number) @IsInt() @Min(1) pieces!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() lengthCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() widthCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() heightCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive() actualWeightKg!: number;
  /** When true, also advances order from PICKED -> PACKED */
  @IsOptional() @IsBoolean() markOrderPacked?: boolean;
}

export class RemeasureFbaCartonDto {
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() lengthCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() widthCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive() heightCm!: number;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive() actualWeightKg!: number;
}

export class VerifyFbaLabelsDto {
  @IsOptional() @IsArray() @IsString({ each: true }) cartonNos?: string[];
  @IsOptional() @IsBoolean() verifyAll?: boolean;
}

export class DispatchFbaOrderDto {
  @IsString() @IsNotEmpty() @MaxLength(80) carrier!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) trackingNo!: string;
}

// ─── FBA Transfers ────────────────────────────────────────────────────

export class CreateFbaTransferDto {
  @IsOptional() @IsString() warehouseId?: string;
  @IsString() @IsNotEmpty() customerId!: string;
  @IsString() @IsNotEmpty() @MaxLength(16) fcCode!: string;
  @IsOptional() @IsString() @MaxLength(64) amazonShipmentId?: string;
  @IsOptional() @IsString() @MaxLength(40) logisticsProductCode?: string;
  @IsOptional() @IsString() @MaxLength(100) firstMileTrackingNo?: string;
  @Type(() => Number) @IsInt() @Min(1) expectedBoxes!: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) totalWeightKg?: number;
  @IsOptional() @IsString() @MaxLength(240) remark?: string;
}

export class FbaTransferReceiveDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) receivedBoxes?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) totalWeightKg?: number;
  @IsOptional() @IsString() @MaxLength(100) trackingNo?: string;
}

export class FbaTransferPackLabelDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) packedBoxes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) labeledBoxes?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) totalWeightKg?: number;
}

export class FbaTransferDispatchDto {
  @IsOptional() @IsString() @MaxLength(80) carrier?: string;
  @IsOptional() @IsString() @MaxLength(100) trackingNo?: string;
}

export class FbaTransferExceptionDto {
  @IsIn(['DAMAGE', 'SHORTAGE', 'LABEL_ERROR', 'FC_REJECT', 'OTHER']) type!: string;
  @IsString() @IsNotEmpty() @MaxLength(300) reason!: string;
}

export class ResolveFbaTransferExceptionDto {
  @IsIn(['RESUME', 'CANCEL']) action!: 'RESUME' | 'CANCEL';
  @IsOptional() @IsString() @MaxLength(300) resolution?: string;
}
