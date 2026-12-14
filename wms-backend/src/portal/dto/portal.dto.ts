import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class PortalReceivingItemDto {
  @IsString()
  productId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedQty: number;
}

export class PortalCreateReceivingDto {
  @IsString()
  warehouseId: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;

  @IsOptional()
  @IsIn(['DROPSHIP', 'FBA'])
  storageType?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PortalReceivingItemDto)
  items: PortalReceivingItemDto[];
}

export class PortalOutboundItemDto {
  @IsString()
  productId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  requiredQty: number;
}

export class PortalCreateOutboundDto {
  @IsString()
  warehouseId: string;

  @IsOptional()
  @IsString()
  customerRef?: string;

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;

  @IsString()
  recipientName: string;

  @IsOptional()
  @IsString()
  recipientPhone?: string;

  @IsOptional()
  @IsString()
  recipientCountry?: string;

  @IsOptional()
  @IsString()
  recipientProvince?: string;

  @IsOptional()
  @IsString()
  recipientCity?: string;

  @IsOptional()
  @IsString()
  recipientZip?: string;

  @IsOptional()
  @IsString()
  recipientAddress1?: string;

  @IsOptional()
  @IsString()
  remark?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => PortalOutboundItemDto)
  items: PortalOutboundItemDto[];
}

export class PortalUploadLabelDto {
  @IsString()
  fileName: string;

  @IsOptional()
  @IsIn(['PDF', 'ZPL', 'PNG'])
  format?: string;

  @IsString()
  contentBase64: string;

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsOptional()
  @IsString()
  trackingNo?: string;
}
