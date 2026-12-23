import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CONFIRMATION_CODES, type ConfirmationCode } from '../../bills/dto/bill.dto';

export const CARRIER_ADAPTER_TYPES = [
  'SANDBOX',
  'SHIPPO',
  'EASYPOST',
  'UNIUNI',
  'GOFO',
  'AUSTRALIA_POST',
  'ROYAL_MAIL',
] as const;
export const CARRIER_OWNER_TYPES = ['WAREHOUSE', 'CUSTOMER'] as const;
export const CARRIER_LABEL_FORMATS = ['ZPL', 'PDF'] as const;

export class CreateCarrierAccountDto {
  @IsString()
  @IsNotEmpty({ message: '账号编码不能为空' })
  @MaxLength(48)
  code!: string;

  @IsString()
  @IsNotEmpty({ message: '账号名称不能为空' })
  @MaxLength(100)
  name!: string;

  @IsIn(CARRIER_ADAPTER_TYPES, {
    message: `适配器类型可选：${CARRIER_ADAPTER_TYPES.join(' / ')}`,
  })
  adapterType!: (typeof CARRIER_ADAPTER_TYPES)[number];

  @IsOptional()
  @IsIn(CARRIER_OWNER_TYPES, { message: '归属模式可选：WAREHOUSE / CUSTOMER' })
  ownerType?: (typeof CARRIER_OWNER_TYPES)[number];

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  carrierCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  externalAccountId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBaseUrl?: string;

  @IsOptional()
  @IsIn(CARRIER_LABEL_FORMATS, { message: '面单格式可选：ZPL / PDF' })
  labelFormat?: (typeof CARRIER_LABEL_FORMATS)[number];

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateCarrierAccountDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsIn(CARRIER_ADAPTER_TYPES)
  adapterType?: (typeof CARRIER_ADAPTER_TYPES)[number];

  @IsOptional()
  @IsIn(CARRIER_OWNER_TYPES)
  ownerType?: (typeof CARRIER_OWNER_TYPES)[number];

  @IsOptional()
  @IsString()
  warehouseId?: string | null;

  @IsOptional()
  @IsString()
  customerId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  carrierCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  apiToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  externalAccountId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  apiBaseUrl?: string | null;

  @IsOptional()
  @IsIn(CARRIER_LABEL_FORMATS)
  labelFormat?: (typeof CARRIER_LABEL_FORMATS)[number];

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class RateShopDto {
  @IsOptional()
  @IsString()
  carrierAccountId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;
}

export class AutoRateShopDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxTransitDays?: number;

  @IsOptional()
  @IsBoolean()
  allowAir?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  markupPct?: number;

  @IsOptional()
  @IsBoolean()
  autoBuy?: boolean;

  @IsOptional()
  @IsBoolean()
  includeLocalCostCards?: boolean;

  @IsOptional()
  @IsIn(CARRIER_LABEL_FORMATS)
  labelFormat?: (typeof CARRIER_LABEL_FORMATS)[number];

  @IsOptional()
  @IsBoolean()
  forceRegenerate?: boolean;
}

export class BuyLabelDto {
  @IsOptional()
  @IsString()
  carrierAccountId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  serviceLevel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  rateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  shipmentId?: string;

  @IsOptional()
  @IsIn(CARRIER_LABEL_FORMATS)
  labelFormat?: (typeof CARRIER_LABEL_FORMATS)[number];

  @IsOptional()
  @IsBoolean()
  forceRegenerate?: boolean;
}

export class VoidLabelDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class GenerateLabelDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

  @IsOptional()
  @IsString()
  carrierAccountId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  serviceLevel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  rateId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  shipmentId?: string;

  @IsOptional()
  @IsIn(CARRIER_LABEL_FORMATS)
  labelFormat?: (typeof CARRIER_LABEL_FORMATS)[number];

  @IsOptional()
  @IsBoolean()
  forceRegenerate?: boolean;
}

export class TrackingWebhookDto {
  @IsString()
  @IsNotEmpty({ message: '跟踪号不能为空' })
  @MaxLength(80)
  trackingNo!: string;

  @IsString()
  @IsNotEmpty({ message: '轨迹状态不能为空' })
  @MaxLength(60)
  status!: string; // IN_TRANSIT | OUT_FOR_DELIVERY | DELIVERED | EXCEPTION

  @IsOptional()
  @IsString()
  @MaxLength(300)
  detail?: string;
}

export class FuelImportRowDto {
  @IsString()
  @IsNotEmpty()
  billNo!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  fuelAmount!: number;
}

export class ImportFuelActualsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FuelImportRowDto)
  rows!: FuelImportRowDto[];

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  surchargeCode?: string;

  @IsOptional()
  @IsBoolean()
  applyFinalize?: boolean;

  @IsOptional()
  @IsArray()
  @IsIn(CONFIRMATION_CODES, { each: true, message: `确认码必须是 ${CONFIRMATION_CODES.join(' / ')} 之一` })
  confirmations?: ConfirmationCode[];
}
