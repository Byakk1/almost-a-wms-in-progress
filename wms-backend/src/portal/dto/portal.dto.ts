import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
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

export const PORTAL_EXPORT_ENTITY_TYPES = [
  'OUTBOUND_ORDER',
  'INVENTORY_STOCK',
  'INVENTORY_FLOW',
  'BILL',
  'ACCOUNT_FLOW',
] as const;

export class PortalCreateExportJobDto {
  @IsIn(PORTAL_EXPORT_ENTITY_TYPES)
  entityType: (typeof PORTAL_EXPORT_ENTITY_TYPES)[number];

  @IsOptional()
  @IsIn(['XLSX', 'CSV', 'PDF'])
  fileFormat?: 'XLSX' | 'CSV' | 'PDF';

  @IsOptional()
  @IsObject()
  filters?: Record<string, unknown>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  selectedIds?: string[];

  @IsOptional()
  @IsObject()
  options?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  templateId?: string;
}
