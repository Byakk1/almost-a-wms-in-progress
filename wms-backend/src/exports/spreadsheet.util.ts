import * as fs from 'node:fs';
import * as ExcelJS from 'exceljs';
import type { ExportColumnSpec } from './export.types';

const NUMERIC_STRING_RE = /^-?\d+(\.\d+)?$/;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/**
 * Identifier columns that MUST be formatted as text (`numFmt = '@'`) in Excel
 * to prevent scientific notation / leading-zero stripping / float precision loss.
 */
export const TEXT_IDENTIFIER_FIELDS: ReadonlySet<string> = new Set([
  'trackingNo',
  'trackingNo1',
  'orderNo',
  'platformRef',
  'customerRef',
  'billNo',
  'receivingNo',
  'sku',
  'skuNumber',
  'externalSkuId',
  'recipientZip',
  'serialNo',
  'bankAccountNo',
  'exceptionNo',
  'countNo',
  'refNo',
  'refId',
  'sourceNo',
  'noticeNo',
  'exchangeNo',
  'referenceNo',
  'taxRegistrationNo',
  'swiftCode',
  'batchNo',
  'barcode',
]);

function isDecimalLike(raw: unknown): raw is { toString(): string } {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    !(raw instanceof Date) &&
    typeof (raw as { toNumber?: unknown }).toNumber === 'function' &&
    typeof (raw as { toString?: unknown }).toString === 'function'
  );
}

/**
 * RFC 4180 CSV cell escaping with formula-injection neutralization that preserves
 * signed numeric integrity (negative numbers like `-123.45` are NOT prefixed with `'`).
 */
export function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? String(raw) : '';
  }
  if (isDecimalLike(raw)) {
    const numStr = raw.toString();
    if (NUMERIC_STRING_RE.test(numStr)) return numStr;
  }

  let str = String(raw);
  if (NUMERIC_STRING_RE.test(str)) {
    return str;
  }
  if (FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Format a Date / ISO string as `YYYY-MM-DD HH:mm:ss` in the given IANA timezone.
 */
export function formatExportTimestamp(
  value: Date | string | null | undefined,
  timeZone = 'UTC',
): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const tz = timeZone?.trim() || 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const map: Record<string, string> = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    const hh = map.hour === '24' ? '00' : map.hour;
    return `${map.year}-${map.month}-${map.day} ${hh}:${map.minute}:${map.second}`;
  } catch {
    return date.toISOString().slice(0, 19).replace('T', ' ');
  }
}

export class StreamingCsvWriter {
  private readonly stream: fs.WriteStream;
  private readonly columns: readonly ExportColumnSpec[];
  private headerWritten = false;
  private closed = false;

  constructor(
    private readonly targetPath: string,
    columns: readonly ExportColumnSpec[],
  ) {
    this.columns = columns;
    this.stream = fs.createWriteStream(targetPath, { encoding: 'utf8' });
  }

  private async writeChunk(chunk: string): Promise<void> {
    if (!this.stream.write(chunk)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          cleanup();
          resolve();
        };
        const onError = (err: Error) => {
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          this.stream.off('drain', onDrain);
          this.stream.off('error', onError);
        };
        this.stream.once('drain', onDrain);
        this.stream.once('error', onError);
      });
    }
  }

  async writeHeader(): Promise<void> {
    if (this.headerWritten) return;
    this.headerWritten = true;
    const headerLine = this.columns.map((c) => escapeCsvCell(c.header)).join(',');
    await this.writeChunk(`\uFEFF${headerLine}`);
  }

  async writeRow(row: Record<string, unknown>): Promise<void> {
    if (!this.headerWritten) {
      await this.writeHeader();
    }
    const line = this.columns.map((c) => escapeCsvCell(row[c.field])).join(',');
    await this.writeChunk(`\r\n${line}`);
  }

  async finish(): Promise<number> {
    if (!this.headerWritten) {
      await this.writeHeader();
    }
    if (!this.closed) {
      this.closed = true;
      await new Promise<void>((resolve, reject) => {
        this.stream.once('finish', () => resolve());
        this.stream.once('error', reject);
        this.stream.end();
      });
    }
    const stat = await fs.promises.stat(this.targetPath);
    return stat.size;
  }

  async abort(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.stream.destroy();
    }
    await fs.promises.unlink(this.targetPath).catch(() => undefined);
  }
}

export class StreamingXlsxWriter {
  private readonly workbook: ExcelJS.stream.xlsx.WorkbookWriter;
  private readonly sheets: ExcelJS.Worksheet[] = [];
  private finished = false;

  constructor(private readonly targetPath: string) {
    this.workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: targetPath,
      useStyles: true,
      useSharedStrings: false,
    });
  }

  addSheet(name: string, columns: readonly ExportColumnSpec[]) {
    const safeName = name.replace(/[\\/*?:[\]]/g, '_').slice(0, 31) || 'Sheet1';
    const sheet = this.workbook.addWorksheet(safeName, {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    this.sheets.push(sheet);

    const textColIndices = new Set<number>();
    sheet.columns = columns.map((col, idx) => {
      const isText = Boolean(col.isTextIdentifier || TEXT_IDENTIFIER_FIELDS.has(col.field));
      if (isText) textColIndices.add(idx + 1);
      return {
        header: col.header,
        key: col.field,
        width: col.width ?? Math.min(40, Math.max(14, col.header.length + 4)),
        style: isText ? { numFmt: '@' } : undefined,
      };
    });

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true };
    headerRow.commit();

    return {
      writeRow: (row: Record<string, unknown>) => {
        const values = columns.map((col, idx) => {
          const raw = row[col.field];
          if (raw === null || raw === undefined || raw === '') return '';
          if (textColIndices.has(idx + 1)) {
            // Preserve exact identifier digits as plain string; never prepend `'`.
            return String(raw);
          }
          if (typeof raw === 'number') {
            return Number.isFinite(raw) ? raw : '';
          }
          if (isDecimalLike(raw)) {
            const num = Number(raw.toString());
            return Number.isFinite(num) ? num : raw.toString();
          }
          // Plain strings in XLSX never evaluate as formulas unless written as { formula }.
          // Never prepend `'` so round-trip imports and SKUs stay intact.
          return String(raw);
        });

        const excelRow = sheet.addRow(values);
        for (const colIdx of textColIndices) {
          const cell = excelRow.getCell(colIdx);
          cell.numFmt = '@';
        }
        excelRow.commit();
      },
      commit: () => {
        sheet.commit();
      },
    };
  }

  async finish(): Promise<number> {
    if (!this.finished) {
      this.finished = true;
      await this.workbook.commit();
    }
    const stat = await fs.promises.stat(this.targetPath);
    return stat.size;
  }

  async abort(): Promise<void> {
    await fs.promises.unlink(this.targetPath).catch(() => undefined);
  }
}

/**
 * Convenience helper to stream tabular rows into either CSV or XLSX using a single callback.
 */
export async function writeTabularExport(params: {
  targetFilePath: string;
  fileFormat: 'CSV' | 'XLSX';
  sheetName: string;
  columns: readonly ExportColumnSpec[];
  produceRows: (emit: (row: Record<string, unknown>) => Promise<void>) => Promise<void>;
}): Promise<{ rowCount: number; sizeBytes: number }> {
  let rowCount = 0;

  if (params.fileFormat === 'CSV') {
    const writer = new StreamingCsvWriter(params.targetFilePath, params.columns);
    try {
      await writer.writeHeader();
      await params.produceRows(async (row) => {
        await writer.writeRow(row);
        rowCount += 1;
      });
      const sizeBytes = await writer.finish();
      return { rowCount, sizeBytes };
    } catch (err) {
      await writer.abort();
      throw err;
    }
  }

  const writer = new StreamingXlsxWriter(params.targetFilePath);
  try {
    const sheet = writer.addSheet(params.sheetName, params.columns);
    await params.produceRows((row) => {
      sheet.writeRow(row);
      rowCount += 1;
      return Promise.resolve();
    });
    sheet.commit();
    const sizeBytes = await writer.finish();
    return { rowCount, sizeBytes };
  } catch (err) {
    await writer.abort();
    throw err;
  }
}
