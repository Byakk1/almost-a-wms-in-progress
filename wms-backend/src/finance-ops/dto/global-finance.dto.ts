import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateBillingEntityDto {
  @IsString()
  @MaxLength(40)
  code!: string;

  @IsString()
  @MaxLength(160)
  legalName!: string;

  @IsString()
  @MaxLength(4)
  countryCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  taxRegNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  defaultCurrency?: string;

  @IsOptional()
  bankDetailsJson?: Record<string, unknown>;
}

export class UpdateBillingEntityDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  taxRegNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  defaultCurrency?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  bankDetailsJson?: Record<string, unknown>;
}

export class CreateCreditNoteDto {
  @IsString()
  billId!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  amount!: number;

  @IsString()
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  billingEntityId?: string;
}

export class CreateBillDisputeDto {
  @IsString()
  billId!: string;

  @IsOptional()
  @IsString()
  billChargeDetailId?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  disputedAmount!: number;

  @IsString()
  @MaxLength(1000)
  reason!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  evidenceUrls?: string[];
}

export class ResolveBillDisputeDto {
  @IsIn(['RESOLVED_CREDITED', 'RESOLVED_REJECTED'])
  outcome!: 'RESOLVED_CREDITED' | 'RESOLVED_REJECTED';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  resolutionNote?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  approvedCreditAmount?: number;

  @IsOptional()
  @IsBoolean()
  autoApproveCreditNote?: boolean;
}

export class RunArDunningDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  overdueDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  holdDays?: number;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class SyncAccountingDto {
  @IsIn(['QUICKBOOKS_ONLINE', 'XERO', 'GL_JOURNAL'])
  provider!: 'QUICKBOOKS_ONLINE' | 'XERO' | 'GL_JOURNAL';
}

export class SyncFxFeedDto {
  @IsOptional()
  @IsIn(['ECB', 'OPENEXCHANGERATES', 'MANUAL'])
  source?: 'ECB' | 'OPENEXCHANGERATES' | 'MANUAL';

  @IsOptional()
  @IsString()
  effectiveDate?: string;

  @IsOptional()
  rates?: Record<string, number>;
}
