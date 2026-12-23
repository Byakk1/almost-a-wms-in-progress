/**
 * Lightweight RFC-4180 CSV parser and safe serializer for Day-1 onboarding imports.
 * Handles UTF-8 BOM, CRLF/LF newlines, quoted cells with embedded commas/quotes,
 * and spreadsheet formula-injection neutralization when exporting error CSVs.
 */

export interface ParsedCsvRow {
  rowNo: number; // 1-based data row index (row 2 in spreadsheet = rowNo 2)
  raw: Record<string, string>;
}

export function parseCsvTable(csvText: string): { headers: string[]; rows: ParsedCsvRow[] } {
  const cleaned = String(csvText ?? '').replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return { headers: [], rows: [] };

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i++;
      row.push(field);
      matrix.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      matrix.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    matrix.push(row);
  }

  // Filter trailing completely empty lines
  const nonEmpty = matrix.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0].map((h) => h.trim());
  const rows: ParsedCsvRow[] = [];
  for (let idx = 1; idx < nonEmpty.length; idx++) {
    const cells = nonEmpty[idx];
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      rec[key] = (cells[c] ?? '').trim();
    }
    rows.push({ rowNo: idx + 1, raw: rec });
  }

  return { headers, rows };
}

/** Case- and separator-insensitive key lookup (e.g. `locationCode`, `location_code`, `库位编码`). */
export function pickCsvCell(
  raw: Record<string, string>,
  aliases: string[],
): string {
  const normalizedMap = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    normalizedMap.set(k.trim().toLowerCase().replace(/[\s_-]+/g, ''), v);
  }
  for (const alias of aliases) {
    const val = normalizedMap.get(alias.trim().toLowerCase().replace(/[\s_-]+/g, ''));
    if (val !== undefined && val !== '') return val.trim();
  }
  return '';
}

function escapeCsvCell(val: unknown, neutralizeFormula = true): string {
  let str = String(val ?? '');
  if (neutralizeFormula && (/^[=+@\t\r]/.test(str) || /^-(?!\d+(\.\d+)?$)/.test(str))) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvText(headers: string[], rows: Array<Record<string, unknown>>): string {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h, false)).join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => escapeCsvCell(r[h], true)).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
