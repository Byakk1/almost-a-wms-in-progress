import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const DISCREPANCY_TYPES = [
  'SHORTAGE',
  'OVERAGE',
  'DAMAGED',
  'UNEXPECTED_SKU',
  'LABEL_MISMATCH',
  'EXPIRED',
] as const;

export type DiscrepancyType = (typeof DISCREPANCY_TYPES)[number];

export const DISCREPANCY_STATUSES = [
  'OPEN',
  'WAITING_CUSTOMER',
  'APPROVED',
  'REJECTED',
  'RESOLVED',
  'CLOSED',
] as const;

export type DiscrepancyStatus = (typeof DISCREPANCY_STATUSES)[number];

export const DISCREPANCY_DECISIONS = [
  'ACCEPT_TO_STOCK',
  'RETURN_TO_SUPPLIER',
  'SCRAP',
  'CLAIM_CARRIER',
  'HOLD',
] as const;

export type DiscrepancyDecision = (typeof DISCREPANCY_DECISIONS)[number];

export class ListDiscrepanciesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;

  @IsOptional()
  @IsIn(DISCREPANCY_STATUSES)
  status?: DiscrepancyStatus;

  @IsOptional()
  @IsIn(DISCREPANCY_TYPES)
  type?: DiscrepancyType;

  @IsOptional()
  @IsString()
  receivingOrderId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;
}

export class RequestCustomerDiscrepancyDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  billableFee?: number;
}

export class DecideDiscrepancyDto {
  @IsIn(DISCREPANCY_DECISIONS, {
    message: `处置决策必须为 ${DISCREPANCY_DECISIONS.join(' / ')}`,
  })
  decision!: DiscrepancyDecision;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ResolveDiscrepancyDto {
  @IsOptional()
  @IsIn(DISCREPANCY_DECISIONS)
  decision?: DiscrepancyDecision;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  billableFee?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  resolutionNote?: string;

  @IsOptional()
  @IsString()
  targetLocationId?: string;
}
