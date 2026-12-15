export type ExportJobCategory = 'EXPORT' | 'IMPORT_ERROR';
export type ExportVisibility = 'STAFF' | 'CUSTOMER';
export type ExportFileFormat = 'XLSX' | 'CSV' | 'PDF' | 'ZIP';

export type ExportEntityType =
  | 'OUTBOUND_ORDER'
  | 'INVENTORY_STOCK'
  | 'INVENTORY_FLOW'
  | 'STOCK_COUNT'
  | 'OUTBOUND_EXCEPTION'
  | 'REPORT'
  | 'BILL'
  | 'ACCOUNT_FLOW'
  | 'PAYMENT_RECEIPTS'
  | 'ORDER_LABEL_BATCH'
  | 'RECEIVING'
  | 'RETURN'
  | 'UNCLAIMED'
  | 'FBA_ORDER'
  | 'PRODUCT'
  | 'AUDIT_LOG';

export interface ExportJobPayload {
  filters?: Record<string, unknown>;
  selectedIds?: string[];
  options?: Record<string, unknown>;
  templateId?: string;
}

export interface ResolvedExportContext {
  actorId: string;
  actorRole: string;
  visibility: ExportVisibility;
  /** Non-null iff visibility === 'CUSTOMER' (derived from live User row). */
  customerId: string | null;
  /** Persisted warehouse scope from request time (never re-read ALS in worker). */
  warehouseId: string | null;
  timezone: string;
}

export interface StreamWriteResult {
  fileName: string;
  mimeType: string;
  rowCount: number;
  sizeBytes: number;
}

export interface ExportColumnSpec {
  field: string;
  header: string;
  width?: number;
  isTextIdentifier?: boolean;
}

export interface ExportHandler {
  readonly entityType: ExportEntityType;
  readonly allowedRoles: readonly string[];
  readonly supportedFormats: readonly ExportFileFormat[];
  readonly maxRows: number;

  count(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
    fileFormat?: ExportFileFormat,
  ): Promise<number>;
  writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult>;
}

export const MIME_TYPE_BY_FORMAT: Record<ExportFileFormat, string> = {
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  CSV: 'text/csv; charset=utf-8',
  PDF: 'application/pdf',
  ZIP: 'application/zip',
};

export function extensionForFormat(format: ExportFileFormat): string {
  return format.toLowerCase();
}

/**
 * Warehouse.timezone is non-nullable with `@default("UTC")`.
 * Fall back to `BILLING_TIMEZONE` when warehouse timezone is unset or default "UTC".
 */
export function resolveExportTimezone(warehouseTimezone?: string | null): string {
  const whTz = warehouseTimezone?.trim();
  if (whTz && whTz.toUpperCase() !== 'UTC') {
    return whTz;
  }
  const billingTz = (process.env.BILLING_TIMEZONE ?? 'UTC').trim();
  return billingTz || 'UTC';
}
