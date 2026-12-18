import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

// ─── Zone Schemes & Weight Bands (M6.2) ──────────────────────────────

export class ZoneSchemeEntryDto {
  @IsOptional()
  @IsString()
  origin?: string;

  @IsString()
  destination: string;

  @IsString()
  zone: string;
}

export class AddZoneSchemeEntriesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ZoneSchemeEntryDto)
  entries: ZoneSchemeEntryDto[];
}

export class CreateZoneSchemeDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsOptional()
  @IsString()
  countryCode?: string;

  @IsOptional()
  @IsString()
  remark?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ZoneSchemeEntryDto)
  entries?: ZoneSchemeEntryDto[];
}

export class WeightBandEntryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  rangeStart: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  rangeEnd?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sortOrder?: number;
}

export class CreateWeightBandTemplateDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsIn(['PER_ORDER', 'PER_KG'])
  chargeUnit?: string;

  @IsOptional()
  @IsString()
  remark?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WeightBandEntryDto)
  entries: WeightBandEntryDto[];
}

export class ApplyWeightTemplateDto {
  @IsArray()
  @IsString({ each: true })
  zones: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  defaultUnitPrice?: number;
}

// ─── Fuel Surcharge Rates (M6.3) ─────────────────────────────────────

export class CreateFuelRateDto {
  @IsString()
  carrier: string;

  @IsOptional()
  @IsString()
  serviceCode?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(200)
  ratePct: number;

  @IsDateString()
  effectiveFrom: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  note?: string;
}

// ─── Price Packages & Formal Quotes (M6.4) ───────────────────────────

export class CreatePricePackageDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.7)
  @Max(1.0)
  defaultDiscountRatio?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  rateCardIds?: string[];
}

export class AssignPricePackageDto {
  @IsString()
  customerId: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.7)
  @Max(1.0)
  discountRatio?: number;
}

export class CreateFreightQuoteDto {
  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsString()
  carrier: string;

  @IsString()
  destination: string;

  @IsOptional()
  @IsString()
  origin?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.001)
  weightKg: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  length?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  width?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  height?: number;

  @IsOptional()
  @IsDateString()
  validUntil?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}

// ─── Bill Templates (M6.5) ───────────────────────────────────────────

export class CreateBillTemplateDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  headerTitle?: string;

  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @IsOptional()
  @IsString()
  paymentTerms?: string;

  @IsOptional()
  @IsString()
  footerNote?: string;

  @IsOptional()
  @IsBoolean()
  showLogo?: boolean;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

// ─── Payment Notices & FX Exchange (M6.6) ────────────────────────────

export class CreatePaymentNoticeDto {
  @IsString()
  customerId: string;

  @IsOptional()
  @IsString()
  billId?: string;

  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @IsOptional()
  @IsString()
  remitCurrency?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  remitAmount: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.000001)
  exchangeRate?: number;

  @IsOptional()
  @IsString()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  proofUrl?: string;

  @IsOptional()
  @IsBoolean()
  settleBill?: boolean;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class PortalPaymentNoticeDto {
  @IsOptional()
  @IsString()
  billId?: string;

  @IsOptional()
  @IsString()
  bankAccountId?: string;

  @IsOptional()
  @IsString()
  remitCurrency?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  remitAmount: number;

  @IsOptional()
  @IsString()
  referenceNo?: string;

  @IsOptional()
  @IsString()
  proofUrl?: string;

  @IsOptional()
  @IsBoolean()
  settleBill?: boolean;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class VerifyPaymentNoticeDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.000001)
  exchangeRate?: number;

  @IsOptional()
  @IsBoolean()
  settleBill?: boolean;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class RejectReasonDto {
  @IsString()
  reason: string;
}

export class CreateCurrencyExchangeDto {
  @IsString()
  customerId: string;

  @IsString()
  fromCurrency: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  fromAmount: number;

  @IsString()
  toCurrency: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.000001)
  exchangeRate?: number;

  @IsOptional()
  @IsString()
  remark?: string;
}

// ─── Manual Charges & Credit Limit Applications (M6.7) ───────────────

export class CreateManualChargeDto {
  @IsString()
  customerId: string;

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsIn(['HANDLING', 'STORAGE_ADJ', 'VAS', 'CLAIM_CREDIT', 'CARRIER_CLAWBACK', 'OTHER'])
  chargeType?: string;

  @IsString()
  description: string;

  @Type(() => Number)
  @IsNumber()
  amount: number;

  @IsOptional()
  @IsString()
  currency?: string;

  @IsOptional()
  @IsBoolean()
  taxable?: boolean;

  @IsOptional()
  @IsDateString()
  chargeDate?: string;

  @IsOptional()
  @IsString()
  remark?: string;
}

export class CreateCreditAppDto {
  @IsString()
  customerId: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  requestedLimit: number;

  @IsString()
  reason: string;
}

export class PortalCreditAppDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  requestedLimit: number;

  @IsString()
  reason: string;
}

export class ReviewCreditAppDto {
  @IsOptional()
  @IsString()
  reviewNote?: string;
}
