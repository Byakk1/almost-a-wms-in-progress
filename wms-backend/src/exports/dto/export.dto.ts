import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import type { ExportEntityType, ExportFileFormat } from '../export.types';

export const SUPPORTED_EXPORT_ENTITY_TYPES = [
  'OUTBOUND_ORDER',
  'INVENTORY_STOCK',
  'INVENTORY_FLOW',
  'STOCK_COUNT',
  'OUTBOUND_EXCEPTION',
  'REPORT',
  'BILL',
  'ACCOUNT_FLOW',
  'PAYMENT_RECEIPTS',
  'ORDER_LABEL_BATCH',
] as const;

export const BATCH1_ENTITY_TYPES = SUPPORTED_EXPORT_ENTITY_TYPES;

export class ExportColumnMappingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  field!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  header!: string;
}

export class CreateExportTemplateDto {
  @IsString()
  @IsNotEmpty({ message: '模板名称不能为空' })
  @MaxLength(100)
  name!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExportColumnMappingDto)
  columns!: ExportColumnMappingDto[];

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateExportTemplateDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExportColumnMappingDto)
  columns?: ExportColumnMappingDto[];

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class CreateExportJobDto {
  @IsIn(SUPPORTED_EXPORT_ENTITY_TYPES)
  entityType!: ExportEntityType;

  @IsOptional()
  @IsIn(['XLSX', 'CSV', 'PDF', 'ZIP'])
  fileFormat?: ExportFileFormat;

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

export class CreateOrderExportJobDto {
  @IsOptional()
  @IsString()
  templateId?: string;

  @IsOptional()
  @IsIn(['XLSX', 'CSV'])
  fileFormat?: 'XLSX' | 'CSV';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  selectedIds?: string[];

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  carrier?: string;

  @IsOptional()
  @IsString()
  platformBatchNo?: string;

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @IsString()
  customerName?: string;

  @IsOptional()
  @IsString()
  creator?: string;

  @IsOptional()
  @IsString()
  createdBy?: string;

  @IsOptional()
  @IsIn(['createdAt', 'submittedAt', 'shippedAt'])
  dateField?: 'createdAt' | 'submittedAt' | 'shippedAt';

  @IsOptional()
  @IsString()
  startDate?: string;

  @IsOptional()
  @IsString()
  endDate?: string;

  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  @IsIn(['ORDER_SUMMARY', 'LINE_DETAIL'])
  exportMode?: 'ORDER_SUMMARY' | 'LINE_DETAIL';
}
