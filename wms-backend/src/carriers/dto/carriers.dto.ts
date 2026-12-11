import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CONFIRMATION_CODES, type ConfirmationCode } from '../../bills/dto/bill.dto';

export class GenerateLabelDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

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
