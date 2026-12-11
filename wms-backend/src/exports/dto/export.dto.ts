import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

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

export class CreateOrderExportJobDto {
  @IsOptional()
  @IsString()
  templateId?: string;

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
  q?: string;

  @IsOptional()
  @IsIn(['ORDER_SUMMARY', 'LINE_DETAIL'])
  exportMode?: 'ORDER_SUMMARY' | 'LINE_DETAIL';
}
