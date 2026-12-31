import PDFDocument from 'pdfkit';

/**
 * ISO/IEC 15417 Code 128 (Code Set B) pure-TypeScript vector encoder,
 * PDFKit vector renderer (4x6 thermal & A4 label grid), ZPL II renderer,
 * and 2-page printable Demo Test Barcode Sheet generator.
 *
 * Every symbol 0..105 has 6 bar/space widths summing to 11 modules;
 * symbol 106 (STOP) has 7 widths summing to 13 modules.
 */
export const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', // 0..7
  '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', // 8..15
  '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', // 16..23
  '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', // 24..31
  '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', // 32..39
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', // 40..47
  '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', // 48..55
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', // 56..63
  '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', // 64..71
  '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', // 72..79
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', // 80..87
  '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', // 88..95
  '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', // 96..103
  '211214', '211232', '2331112', // 104 (START B), 105 (START C), 106 (STOP)
];

const START_B = 104;
const STOP_CODE = 106;

export interface BarcodeLabelItem {
  code: string;
  title?: string;
  subtitle?: string;
  badge?: string;
  copies?: number;
}

/** Sanitize text for printable ASCII Code128B (char codes 32..126). */
export function sanitizeCode128Text(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^\x20-\x7E]/g, '');
  return cleaned;
}

/** Sanitize text for safe ZPL II ^FD payloads (neutralizes ^, ~, and control chars). */
export function sanitizeZplText(raw: string): string {
  return String(raw ?? '')
    .replace(/[\^~\r\n\t]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

/**
 * Encodes a printable ASCII string into Code 128B module runs.
 * Returns widths alternating [bar, space, bar, space, ..., bar] plus total module count.
 */
export function encodeCode128B(input: string): {
  text: string;
  codes: number[];
  checksum: number;
  widths: number[];
  totalModules: number;
} {
  const text = sanitizeCode128Text(input);
  if (!text) {
    throw new Error('Code128B input must contain at least one printable ASCII character');
  }

  const codes: number[] = [START_B];
  let sum = START_B;

  for (let i = 0; i < text.length; i++) {
    const val = text.charCodeAt(i) - 32;
    if (val < 0 || val > 94) {
      throw new Error(`Unsupported Code128B character at index ${i}`);
    }
    codes.push(val);
    sum += val * (i + 1);
  }

  const checksum = sum % 103;
  codes.push(checksum);
  codes.push(STOP_CODE);

  const widths: number[] = [];
  let totalModules = 0;
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let j = 0; j < pattern.length; j++) {
      const w = Number(pattern[j]);
      widths.push(w);
      totalModules += w;
    }
  }

  return { text, codes, checksum, widths, totalModules };
}

/** Draws a crisp vector Code128B barcode into a PDFKit document inside the target box. */
export function drawCode128Vector(
  doc: PDFKit.PDFDocument,
  value: string,
  x: number,
  y: number,
  boxWidth: number,
  barHeight: number,
  options?: { showText?: boolean; fontSize?: number; maxModuleWidth?: number },
): void {
  const encoded = encodeCode128B(value);
  // ISO-15417 recommends >= 10x module quiet zone on each side
  const quietModules = 10;
  const fullModules = encoded.totalModules + quietModules * 2;
  const maxModW = options?.maxModuleWidth ?? 2.2;
  const modW = Math.min(maxModW, boxWidth / fullModules);
  const drawnWidth = encoded.totalModules * modW;
  let cursorX = x + (boxWidth - drawnWidth) / 2;

  doc.save();
  doc.fillColor('#000000');
  for (let i = 0; i < encoded.widths.length; i++) {
    const runW = encoded.widths[i] * modW;
    if (i % 2 === 0) {
      doc.rect(cursorX, y, runW, barHeight).fill();
    }
    cursorX += runW;
  }
  doc.restore();

  if (options?.showText !== false) {
    const fontSize = options?.fontSize ?? 9;
    doc
      .font('Courier-Bold')
      .fontSize(fontSize)
      .fillColor('#111827')
      .text(encoded.text, x, y + barHeight + 3, {
        width: boxWidth,
        align: 'center',
        lineBreak: false,
        ellipsis: true,
      });
  }
}

/** Generates ZPL II 4x6 (203 DPI: 812x1218 dots) thermal labels for Code128 barcode batches (capped at 500 total labels). */
export function renderBarcodeBatchZpl(items: BarcodeLabelItem[], maxLabels = 500): string {
  const blocks: string[] = [];
  let remaining = maxLabels;
  for (const item of items) {
    if (remaining <= 0) break;
    const code = sanitizeZplText(sanitizeCode128Text(item.code));
    if (!code) continue;
    const copies = Math.min(remaining, 100, Math.max(1, Math.floor(item.copies ?? 1)));
    remaining -= copies;
    const title = sanitizeZplText(item.title || code).slice(0, 44);
    const subtitle = sanitizeZplText(item.subtitle || '').slice(0, 56);
    const badge = sanitizeZplText(item.badge || 'CHERRY WMS').slice(0, 24);

    blocks.push(
      [
        '^XA',
        '^CI28',
        '^PW812',
        '^LL406',
        `^FO36,24^A0N,26,26^FD${badge}^FS`,
        `^FO36,64^A0N,38,38^FD${title}^FS`,
        subtitle ? `^FO36,112^A0N,24,24^FD${subtitle}^FS` : '',
        `^FO36,158^BY2,2,140^BCN,140,Y,N,N^FD${code}^FS`,
        copies > 1 ? `^PQ${copies}` : '',
        '^XZ',
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  return blocks.join('\n');
}

function collectPdfBuffer(build: (doc: PDFKit.PDFDocument) => void, docOptions: PDFKit.PDFDocumentOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument(docOptions);
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      build(doc);
      doc.end();
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function expandItems(items: BarcodeLabelItem[], maxLabels = 500): BarcodeLabelItem[] {
  const expanded: BarcodeLabelItem[] = [];
  for (const item of items) {
    const copies = Math.min(100, Math.max(1, Math.floor(item.copies ?? 1)));
    for (let c = 0; c < copies; c++) {
      if (expanded.length >= maxLabels) return expanded;
      expanded.push(item);
    }
  }
  return expanded;
}

/** Renders 4x6 inch (288x432 pt) thermal PDF — 1 crisp vector Code128 label per page. */
export function renderBarcodeBatchPdf4x6(items: BarcodeLabelItem[]): Promise<Buffer> {
  const expanded = expandItems(items);
  return collectPdfBuffer(
    (doc) => {
      expanded.forEach((item, idx) => {
        if (idx > 0) doc.addPage({ size: [288, 432], margin: 16 });
        const safeCode = sanitizeCode128Text(item.code);
        const title = sanitizeCode128Text(item.title || safeCode) || safeCode;
        const subtitle = sanitizeCode128Text(item.subtitle || '');
        const badge = sanitizeCode128Text(item.badge || 'CHERRY WMS');

        // Header strip
        doc.rect(16, 16, 256, 26).fill('#111827');
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor('#FFFFFF')
          .text(badge, 24, 24, { width: 240, lineBreak: false, ellipsis: true });

        // Main code headline
        doc
          .font('Helvetica-Bold')
          .fontSize(22)
          .fillColor('#0F172A')
          .text(safeCode, 16, 62, { width: 256, align: 'center', lineBreak: false, ellipsis: true });

        doc
          .font('Helvetica')
          .fontSize(11)
          .fillColor('#334155')
          .text(title, 16, 94, { width: 256, align: 'center', height: 32, ellipsis: true });

        if (subtitle) {
          doc
            .font('Helvetica')
            .fontSize(9)
            .fillColor('#64748B')
            .text(subtitle, 16, 130, { width: 256, align: 'center', height: 26, ellipsis: true });
        }

        // Framed vector Code128B barcode
        doc.roundedRect(16, 174, 256, 152, 6).lineWidth(1).strokeColor('#CBD5E1').stroke();
        drawCode128Vector(doc, safeCode, 24, 194, 240, 96, {
          showText: true,
          fontSize: 12,
          maxModuleWidth: 2.0,
        });

        // Footer
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor('#94A3B8')
          .text(`Label ${idx + 1} / ${expanded.length}  |  Code 128B Vector`, 16, 400, {
            width: 256,
            align: 'center',
          });
      });
    },
    { size: [288, 432], margin: 16, autoFirstPage: true },
  );
}

/** Renders A4 (595.28 x 841.89 pt) 3x7 = 21-per-page vector barcode grid PDF. */
export function renderBarcodeBatchPdfA4Grid(items: BarcodeLabelItem[]): Promise<Buffer> {
  const expanded = expandItems(items);
  const cols = 3;
  const rows = 7;
  const perPage = cols * rows;
  const marginX = 24;
  const marginY = 28;
  const gapX = 10;
  const gapY = 10;
  const cellW = (595.28 - marginX * 2 - gapX * (cols - 1)) / cols;
  const cellH = (841.89 - marginY * 2 - gapY * (rows - 1)) / rows;

  return collectPdfBuffer(
    (doc) => {
      expanded.forEach((item, idx) => {
        if (idx > 0 && idx % perPage === 0) {
          doc.addPage({ size: 'A4', margin: 24 });
        }
        const slot = idx % perPage;
        const r = Math.floor(slot / cols);
        const c = slot % cols;
        const x = marginX + c * (cellW + gapX);
        const y = marginY + r * (cellH + gapY);

        const safeCode = sanitizeCode128Text(item.code);
        const title = sanitizeCode128Text(item.title || safeCode) || safeCode;
        const subtitle = sanitizeCode128Text(item.subtitle || '');

        doc.roundedRect(x, y, cellW, cellH, 4).lineWidth(0.75).strokeColor('#CBD5E1').stroke();
        doc
          .font('Helvetica-Bold')
          .fontSize(9)
          .fillColor('#0F172A')
          .text(title, x + 6, y + 6, { width: cellW - 12, lineBreak: false, ellipsis: true });
        if (subtitle) {
          doc
            .font('Helvetica')
            .fontSize(7.5)
            .fillColor('#64748B')
            .text(subtitle, x + 6, y + 18, { width: cellW - 12, lineBreak: false, ellipsis: true });
        }
        drawCode128Vector(doc, safeCode, x + 6, y + 32, cellW - 12, 50, {
          showText: true,
          fontSize: 8.5,
          maxModuleWidth: 1.5,
        });
      });
    },
    { size: 'A4', margin: 24, autoFirstPage: true },
  );
}

export interface DemoBarcodeSheetData {
  warehouseCode: string;
  warehouseName: string;
  generatedAtIso: string;
  locations: Array<{ code: string; meta: string }>;
  skus: Array<{ code: string; title: string; meta: string }>;
  receivingOrders: Array<{ code: string; meta: string }>;
  outboundOrders: Array<{ code: string; meta: string }>;
  waves: Array<{ code: string; meta: string }>;
}

/**
 * Generates a ready-to-print 2-page A4 Demo Test Barcode Sheet PDF.
 * Page 1: Warehouse Bin Locations + Product SKUs.
 * Page 2: Receiving Orders, Outbound Orders, Picking Waves + 5-step PDA Walkthrough.
 */
export function renderDemoBarcodeSheetPdf(data: DemoBarcodeSheetData): Promise<Buffer> {
  const drawHeader = (doc: PDFKit.PDFDocument, pageNum: number, subtitle: string) => {
    doc.rect(0, 0, 595.28, 58).fill('#0F172A');
    doc
      .font('Helvetica-Bold')
      .fontSize(15)
      .fillColor('#FFFFFF')
      .text('CHERRY WMS  |  DAY-1 TEST BARCODE SHEET', 28, 14, { width: 420 });
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#CBD5E1')
      .text(subtitle, 28, 35, { width: 430 });
    doc
      .font('Courier-Bold')
      .fontSize(9)
      .fillColor('#38BDF8')
      .text(`WH: ${sanitizeCode128Text(data.warehouseCode)}  |  PAGE ${pageNum}/2`, 410, 22, {
        width: 158,
        align: 'right',
      });
  };

  const drawGridSection = (
    doc: PDFKit.PDFDocument,
    sectionTitle: string,
    startY: number,
    cards: Array<{ code: string; title: string; meta?: string }>,
    cols = 3,
    cellH = 74,
  ): number => {
    doc
      .font('Helvetica-Bold')
      .fontSize(10.5)
      .fillColor('#0F172A')
      .text(sectionTitle, 28, startY);
    doc
      .moveTo(28, startY + 14)
      .lineTo(567, startY + 14)
      .lineWidth(0.75)
      .strokeColor('#E2E8F0')
      .stroke();

    const gapX = 10;
    const gapY = 8;
    const cellW = (595.28 - 56 - gapX * (cols - 1)) / cols;
    const gridTop = startY + 20;

    cards.forEach((card, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x = 28 + c * (cellW + gapX);
      const y = gridTop + r * (cellH + gapY);

      doc.roundedRect(x, y, cellW, cellH, 4).lineWidth(0.6).strokeColor('#CBD5E1').stroke();
      doc
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .fillColor('#0F172A')
        .text(sanitizeCode128Text(card.title || card.code), x + 6, y + 5, {
          width: cellW - 12,
          lineBreak: false,
          ellipsis: true,
        });
      if (card.meta) {
        doc
          .font('Helvetica')
          .fontSize(7)
          .fillColor('#64748B')
          .text(sanitizeCode128Text(card.meta), x + 6, y + 16, {
            width: cellW - 12,
            lineBreak: false,
            ellipsis: true,
          });
      }
      drawCode128Vector(doc, card.code, x + 6, y + 27, cellW - 12, 31, {
        showText: true,
        fontSize: 8,
        maxModuleWidth: 1.35,
      });
    });

    const rowCount = Math.max(1, Math.ceil(cards.length / cols));
    return gridTop + rowCount * (cellH + gapY) + 8;
  };

  return collectPdfBuffer(
    (doc) => {
      // ── PAGE 1: Locations & SKUs ──
      drawHeader(
        doc,
        1,
        `Warehouse Bins & Product SKUs  |  Scan directly with USB/Bluetooth scanner or PDA camera  |  ${data.generatedAtIso.slice(0, 10)}`,
      );

      let y = 72;
      y = drawGridSection(
        doc,
        '1. WAREHOUSE BIN LOCATIONS (Scan for Putaway / Pick / Cycle Count)',
        y,
        data.locations.slice(0, 12).map((l) => ({
          code: l.code,
          title: l.code,
          meta: l.meta,
        })),
        3,
        74,
      );

      drawGridSection(
        doc,
        '2. PRODUCT SKUS / BARCODES (Scan for Receiving / Pack / Blind Count)',
        y + 4,
        data.skus.slice(0, 12).map((s) => ({
          code: s.code,
          title: s.title,
          meta: s.meta,
        })),
        3,
        74,
      );

      // ── PAGE 2: Operational Documents & 5-Step PDA Walkthrough ──
      doc.addPage({ size: 'A4', margin: 28 });
      drawHeader(
        doc,
        2,
        `Live Orders, Picking Waves & 3-Minute PDA End-to-End Walkthrough  |  ${sanitizeCode128Text(data.warehouseName)}`,
      );

      let y2 = 72;
      y2 = drawGridSection(
        doc,
        '3. RECEIVING ORDERS (Scan in PDA -> Receive)',
        y2,
        data.receivingOrders.slice(0, 6).map((r) => ({
          code: r.code,
          title: r.code,
          meta: r.meta,
        })),
        3,
        74,
      );

      y2 = drawGridSection(
        doc,
        '4. OUTBOUND ORDERS (Scan in Floor -> S2 Pack & S11 Print)',
        y2 + 2,
        data.outboundOrders.slice(0, 6).map((o) => ({
          code: o.code,
          title: o.code,
          meta: o.meta,
        })),
        3,
        74,
      );

      y2 = drawGridSection(
        doc,
        '5. PICKING WAVES (Scan in PDA -> Wave Pick)',
        y2 + 2,
        data.waves.slice(0, 6).map((w) => ({
          code: w.code,
          title: w.code,
          meta: w.meta,
        })),
        3,
        74,
      );

      // Quick-start walkthrough box
      const boxY = Math.min(y2 + 6, 680);
      doc.roundedRect(28, boxY, 539, 122, 6).fillAndStroke('#F8FAFC', '#CBD5E1');
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#0F172A')
        .text('3-MINUTE END-TO-END PDA SCAN WALKTHROUGH', 40, boxY + 12);

      const steps = [
        '1) RECEIVE: Open /pda -> Receive -> scan a Receiving Order (Section 3), then scan a SKU (Section 2).',
        '2) PUTAWAY: Open /pda -> Putaway -> scan a Bin Location (Section 1) to place stock on shelf.',
        '3) WAVE PICK: Open /pda -> Wave Pick -> scan a Wave (Section 5), Bin (Section 1), and SKU (Section 2).',
        '4) PACK & SHIP: Open /floor/pack-by-sku -> scan SKU (Section 2) or Order (Section 4) to pack & print label.',
        '5) BLIND CYCLE COUNT: Open /pda -> Cycle Count -> scan Bin (Section 1) + SKU (Section 2) + counted qty.',
      ];
      doc.font('Helvetica').fontSize(8.5).fillColor('#334155');
      steps.forEach((line, i) => {
        doc.text(line, 40, boxY + 30 + i * 16, { width: 515 });
      });
    },
    { size: 'A4', margin: 28, autoFirstPage: true },
  );
}
