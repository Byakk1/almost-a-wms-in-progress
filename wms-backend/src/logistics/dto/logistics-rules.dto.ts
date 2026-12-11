import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateOdaAreaDto {
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(24) postalPrefix!: string;
  @IsOptional() @IsString() @MaxLength(40) carrierCode?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) surchargeAmount?: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @IsString() @MaxLength(120) regionName?: string;
}

export class BulkImportOdaDto {
  @IsString() @Length(2, 2) countryCode!: string;
  @IsOptional() @IsString() @MaxLength(40) carrierCode?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) surchargeAmount?: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  /** Comma/newline separated postal prefixes e.g. "X0A, X0B, Y1A" */
  @IsString() @IsNotEmpty() prefixesText!: string;
}

export class UpsertGeoAliasDto {
  @IsString() @Length(2, 2) countryCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(20) canonicalCode!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) aliasName!: string;
  @IsOptional() @IsString() @MaxLength(100) cityName?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateLogisticsRuleDto {
  @IsString() @IsNotEmpty() @MaxLength(40) code!: string;
  @IsString() @IsNotEmpty() @MaxLength(120) name!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) priority?: number;
  @IsOptional() @IsIn(['ROUTING', 'RESTRICTION', 'ADDRESS_CHECK']) ruleType?: string;
  @IsOptional() @IsIn(['ASSIGN_PRODUCT', 'FLAG_WARNING', 'BLOCK']) action?: string;
  @IsOptional() @IsObject() conditions?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(80) targetCarrier?: string;
  @IsOptional() @IsString() @MaxLength(120) targetServiceName?: string;
  @IsOptional() @IsString() @MaxLength(255) blockReason?: string;
}

export class UpdateLogisticsRuleDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) priority?: number;
  @IsOptional() @IsIn(['ROUTING', 'RESTRICTION', 'ADDRESS_CHECK']) ruleType?: string;
  @IsOptional() @IsIn(['ASSIGN_PRODUCT', 'FLAG_WARNING', 'BLOCK']) action?: string;
  @IsOptional() @IsObject() conditions?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(80) targetCarrier?: string;
  @IsOptional() @IsString() @MaxLength(120) targetServiceName?: string;
  @IsOptional() @IsString() @MaxLength(255) blockReason?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class EvaluateLogisticsDto {
  @IsOptional() @IsString() country?: string;
  @IsOptional() @IsString() province?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() postalCode?: string;
  @IsOptional() @IsString() address1?: string;
  @IsOptional() @IsString() carrier?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) weightKg?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) maxLengthCm?: number;
  @IsOptional() @IsBoolean() hasBattery?: boolean;
  @IsOptional() @IsBoolean() isHazardous?: boolean;
}
