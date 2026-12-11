import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export const INTERCEPT_TYPES = ['WAREHOUSE_ONLY', 'CARRIER_INTERCEPT'] as const;
export type InterceptType = (typeof INTERCEPT_TYPES)[number];

export class CreateInterceptDto {
  @IsOptional()
  @IsString()
  outboundOrderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  orderNo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNo?: string;

  @IsOptional()
  @IsIn(INTERCEPT_TYPES, { message: `拦截类型必须是 ${INTERCEPT_TYPES.join(' / ')}` })
  interceptType?: InterceptType;

  @IsString()
  @IsNotEmpty({ message: '拦截原因不能为空' })
  @MaxLength(300)
  reason!: string;
}

export class NotifyLogisticsInterceptDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  logisticsRef?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

export class CompleteInterceptDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  scannedCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  remark?: string;
}

export class CancelInterceptDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}
