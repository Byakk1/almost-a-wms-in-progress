import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, IsUrl, Max, MaxLength, Min } from 'class-validator';

export class CreateWebhookDto {
  @IsString()
  @IsNotEmpty({ message: 'Webhook 名称不能为空' })
  @MaxLength(80)
  name!: string;

  @IsUrl({ require_tld: false, protocols: ['http', 'https'], require_protocol: true }, { message: 'Webhook URL 格式不正确' })
  @MaxLength(500)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  events?: string; // comma-separated or '*'

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;
}

export class EnqueueOutboxDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  eventType!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  entityType!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  entityId!: string;

  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  payload?: Record<string, unknown>;
}

export class DispatchOutboxDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
