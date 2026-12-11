import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export const PRINTER_TYPES = ['ZPL', 'BROWSER_PDF'] as const;
export const PAPER_SIZES = ['4x6', 'A4'] as const;
export const PRINT_DOC_TYPES = [
  'SHIPPING_LABEL',
  'PICK_LIST',
  'PACKING_SLIP',
  'SCAN_FORM',
  'MANIFEST',
] as const;
export const PRINT_FORMATS = ['ZPL', 'HTML', 'PDF'] as const;

export class CreatePrinterProfileDto {
  @IsOptional()
  @IsString()
  warehouseId?: string;

  @IsString()
  @IsNotEmpty({ message: '打印机名称不能为空' })
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsIn(PRINTER_TYPES)
  printerType?: (typeof PRINTER_TYPES)[number];

  @IsOptional()
  @IsIn(PAPER_SIZES)
  paperSize?: (typeof PAPER_SIZES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  endpoint?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdatePrinterProfileDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsIn(PRINTER_TYPES)
  printerType?: (typeof PRINTER_TYPES)[number];

  @IsOptional()
  @IsIn(PAPER_SIZES)
  paperSize?: (typeof PAPER_SIZES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  endpoint?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PrintDocumentDto {
  @IsIn(PRINT_DOC_TYPES, { message: `单据类型必须是 ${PRINT_DOC_TYPES.join(' / ')}` })
  docType!: (typeof PRINT_DOC_TYPES)[number];

  @IsOptional()
  @IsString()
  entityId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  queryCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  printerName?: string;

  @IsOptional()
  @IsIn(PRINT_FORMATS)
  format?: (typeof PRINT_FORMATS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class SyncOrderLabelDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  carrier?: string;

  @IsOptional()
  @IsBoolean()
  forceRegenerate?: boolean;
}
