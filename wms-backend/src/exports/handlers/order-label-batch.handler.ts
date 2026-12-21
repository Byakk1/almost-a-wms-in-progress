import * as fs from 'node:fs';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import * as archiver from 'archiver';
import { PDFDocument } from 'pdf-lib';
import { PrismaService } from '../../prisma/prisma.service';
import { EvidenceStorageService } from '../../evidence/evidence-storage.service';
import { approxBase64Bytes, decodeBase64Strict, sanitizeBase64Payload } from '../../common/base64.util';
import {
  extensionForFormat,
  MIME_TYPE_BY_FORMAT,
  type ExportFileFormat,
  type ExportHandler,
  type ExportJobPayload,
  type ExportJobResultPayload,
  type ExportJobSkippedItem,
  type ResolvedExportContext,
  type StreamWriteResult,
} from '../export.types';

const DEFAULT_MAX_ORDERS = 500;
const DEFAULT_MAX_BYTES = 200 * 1024 * 1024;
const MAX_SKIPPED_STORED = 500;

// Standard 4x6 inch thermal shipping label in PDF points (72 pt / inch).
const THERMAL_4X6_WIDTH_PT = 288;
const THERMAL_4X6_HEIGHT_PT = 432;

const PDF_MAGIC = Buffer.from('%PDF-');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const ALLOWED_DATE_FIELDS = new Set(['createdAt', 'submittedAt', 'shippedAt']);

export type LabelSkipReason = 'NO_LABEL' | 'ZPL_NOT_MERGEABLE' | 'CANCELLED' | 'CORRUPT';

function parseDateBound(raw: unknown, endOfDay: boolean): Date | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function sanitizeFilenameSegment(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

function buildUniqueZipEntryName(
  orderNo: string,
  trackingNo: string | null | undefined,
  ext: string,
  usedNames: Set<string>,
): string {
  const safeOrder = sanitizeFilenameSegment(orderNo) || 'order';
  const safeTracking = trackingNo?.trim() ? sanitizeFilenameSegment(trackingNo.trim()) : '';
  const base = safeTracking ? `${safeOrder}_${safeTracking}` : safeOrder;
  const safeExt = ext.toLowerCase();

  let candidate = `${base}.${safeExt}`;
  let idx = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${base}-${idx}.${safeExt}`;
    idx += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

@Injectable()
export class OrderLabelBatchExportHandler implements ExportHandler {
  readonly entityType = 'ORDER_LABEL_BATCH' as const;
  // Strictly staff fulfillment roles; excludes FINANCE and CUSTOMER.
  readonly allowedRoles = [
    'SUPER_ADMIN',
    'WAREHOUSE_ADMIN',
    'OPERATOR',
    'CUSTOMER_SERVICE',
  ] as const;
  readonly supportedFormats = ['PDF', 'ZIP'] as const;

  get maxRows(): number {
    const raw = Number(process.env.EXPORT_LABEL_MAX_ORDERS);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_ORDERS;
  }

  private getMaxTotalBytes(): number {
    const raw = Number(process.env.EXPORT_LABEL_MAX_BYTES);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_BYTES;
  }

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly evidenceStorage?: EvidenceStorageService,
  ) {}

  private async resolveLabelBuffer(label: {
    contentBase64: string | null;
    objectKey?: string | null;
    warehouseId?: string | null;
  }): Promise<Buffer | null> {
    if (label.contentBase64) {
      return decodeBase64Strict(label.contentBase64);
    }
    if (label.objectKey && this.evidenceStorage) {
      const expectedPrefix = label.warehouseId ? `labels/${label.warehouseId}/` : 'labels/';
      if (
        !label.objectKey.startsWith(expectedPrefix) ||
        label.objectKey.includes('..') ||
        label.objectKey.includes('\\')
      ) {
        return null;
      }
      try {
        return await this.evidenceStorage.getBuffer(label.objectKey);
      } catch {
        return null;
      }
    }
    return null;
  }

  private async resolveWaveIfSpecified(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
  ): Promise<{ id: string; waveNo: string; warehouseId: string } | null> {
    const waveId =
      typeof payload.filters?.waveId === 'string' && payload.filters.waveId.trim()
        ? payload.filters.waveId.trim()
        : null;
    if (!waveId) return null;

    const wave = await this.prisma.wave.findUnique({
      where: { id: waveId },
      select: { id: true, waveNo: true, warehouseId: true },
    });
    if (!wave) {
      throw new NotFoundException('指定的波次不存在');
    }
    if (ctx.warehouseId && wave.warehouseId !== ctx.warehouseId) {
      throw new ForbiddenException('无权导出其他仓库的波次面单');
    }
    return wave;
  }

  private buildWhere(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
    waveId: string | null,
  ): Prisma.OutboundOrderWhereInput {
    const f = payload.filters ?? {};
    const where: Prisma.OutboundOrderWhereInput = {};

    if (ctx.warehouseId) {
      where.warehouseId = ctx.warehouseId;
    } else if (typeof f.warehouseId === 'string' && f.warehouseId.trim()) {
      where.warehouseId = f.warehouseId.trim();
    }

    if (waveId) {
      where.waveOrders = { some: { waveId } };
    }

    if (Array.isArray(payload.selectedIds) && payload.selectedIds.length > 0) {
      where.id = {
        in: payload.selectedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0),
      };
    }

    if (typeof f.status === 'string' && f.status.trim()) {
      where.status = f.status.trim() as Prisma.EnumOutboundOrderStatusFilter<'OutboundOrder'>;
    }
    if (typeof f.carrier === 'string' && f.carrier.trim()) {
      where.carrier = f.carrier.trim();
    }
    if (typeof f.platformBatchNo === 'string' && f.platformBatchNo.trim()) {
      where.platformBatchNo = f.platformBatchNo.trim();
    }
    if (typeof f.customerId === 'string' && f.customerId.trim()) {
      where.customerId = f.customerId.trim();
    } else if (typeof f.customerName === 'string' && f.customerName.trim()) {
      where.customer = { name: { contains: f.customerName.trim(), mode: 'insensitive' } };
    }

    const creatorFilter =
      (typeof f.creator === 'string' && f.creator.trim()) ||
      (typeof f.createdBy === 'string' && f.createdBy.trim()) ||
      '';
    if (creatorFilter) {
      where.creator = { contains: creatorFilter, mode: 'insensitive' };
    }

    const q =
      (typeof f.q === 'string' && f.q.trim()) ||
      (typeof f.orderNo === 'string' && f.orderNo.trim()) ||
      '';
    if (q) {
      where.OR = [
        { orderNo: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { customerRef: { contains: q, mode: 'insensitive' } },
        { platformRef: { contains: q, mode: 'insensitive' } },
      ];
    }

    const dateField =
      typeof f.dateField === 'string' && ALLOWED_DATE_FIELDS.has(f.dateField)
        ? f.dateField
        : 'createdAt';
    const startDate = parseDateBound(f.startDate, false);
    const endDate = parseDateBound(f.endDate, true);
    if (startDate || endDate) {
      (where as Record<string, unknown>)[dateField] = {
        ...(startDate ? { gte: startDate } : {}),
        ...(endDate ? { lte: endDate } : {}),
      };
    }

    return where;
  }

  private async summarizeLatestLabels(
    activeOrderIds: string[],
    format: 'PDF' | 'ZIP',
  ): Promise<{ totalWithLabel: number; exportableCount: number; approxBytes: number }> {
    if (activeOrderIds.length === 0) {
      return { totalWithLabel: 0, exportableCount: 0, approxBytes: 0 };
    }

    // Aggregate latest-label byte size directly in PostgreSQL without loading base64 into Node memory.
    if (typeof (this.prisma as { $queryRaw?: unknown }).$queryRaw === 'function') {
      const rows = await this.prisma.$queryRaw<
        Array<{ total_with_label: number; pdf_mergeable_count: number; approx_bytes: bigint | number | string }>
      >`
        WITH latest_labels AS (
          SELECT DISTINCT ON ("outboundOrderId")
            "outboundOrderId",
            UPPER("format") AS fmt,
            COALESCE(octet_length("contentBase64"), 0) AS b64_len
          FROM "OrderLabel"
          WHERE "outboundOrderId" = ANY(${activeOrderIds})
          ORDER BY "outboundOrderId", "createdAt" DESC, "id" DESC
        )
        SELECT
          COUNT(*)::int AS total_with_label,
          COUNT(*) FILTER (WHERE fmt IN ('PDF', 'PNG'))::int AS pdf_mergeable_count,
          COALESCE(SUM(
            CASE
              WHEN ${format === 'PDF'} THEN
                CASE WHEN fmt IN ('PDF', 'PNG') THEN (b64_len::bigint * 3) / 4 ELSE 0 END
              ELSE
                (b64_len::bigint * 3) / 4
            END
          ), 0)::bigint AS approx_bytes
        FROM latest_labels
      `;
      const row = rows[0];
      const totalWithLabel = Number(row?.total_with_label ?? 0);
      const pdfMergeableCount = Number(row?.pdf_mergeable_count ?? 0);
      const approxBytes = Number(row?.approx_bytes ?? 0);
      return {
        totalWithLabel,
        exportableCount: format === 'PDF' ? pdfMergeableCount : totalWithLabel,
        approxBytes,
      };
    }

    // Fallback for mocked Prisma clients in unit tests without $queryRaw.
    const labels = await this.prisma.orderLabel.findMany({
      where: { outboundOrderId: { in: activeOrderIds } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { outboundOrderId: true, format: true, contentBase64: true },
    });
    const seen = new Set<string>();
    let totalWithLabel = 0;
    let exportableCount = 0;
    let approxBytes = 0;
    for (const lbl of labels) {
      if (seen.has(lbl.outboundOrderId)) continue;
      seen.add(lbl.outboundOrderId);
      totalWithLabel += 1;
      const fmt = (lbl.format || '').toUpperCase();
      const eligible = format === 'PDF' ? fmt === 'PDF' || fmt === 'PNG' : true;
      if (eligible) {
        exportableCount += 1;
        approxBytes += lbl.contentBase64
          ? approxBase64Bytes(sanitizeBase64Payload(lbl.contentBase64))
          : 0;
      }
    }
    return { totalWithLabel, exportableCount, approxBytes };
  }

  /**
   * Synchronous pre-check before job creation:
   * - Enforces wave warehouse access
   * - Rejects > maxOrders (default 500)
   * - Rejects 0 exportable labels (e.g. all cancelled / missing / ZPL-only in PDF mode)
   * - Rejects total latest-label payload > maxTotalBytes (default 200MB) via SQL aggregation
   */
  async count(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
    fileFormat?: ExportFileFormat,
  ): Promise<number> {
    const format: 'PDF' | 'ZIP' = fileFormat === 'ZIP' ? 'ZIP' : 'PDF';
    const wave = await this.resolveWaveIfSpecified(payload, ctx);
    const where = this.buildWhere(payload, ctx, wave?.id ?? null);
    const maxOrders = this.maxRows;

    const matched = await this.prisma.outboundOrder.findMany({
      where,
      select: { id: true, status: true },
      take: maxOrders + 1,
    });
    if (matched.length === 0) return 0;

    if (matched.length > maxOrders) {
      const exactTotal = await this.prisma.outboundOrder.count({ where });
      throw new BadRequestException(
        `当前匹配 ${exactTotal} 张订单，超过批量面单单次上限（${maxOrders} 单），请缩小筛选范围后重试`,
      );
    }

    const activeIds = matched.filter((o) => o.status !== 'CANCELLED').map((o) => o.id);
    if (activeIds.length === 0) {
      throw new BadRequestException('当前范围内订单均已取消，无可导出面单');
    }

    const stats = await this.summarizeLatestLabels(activeIds, format);
    if (stats.exportableCount === 0) {
      if (format === 'PDF' && stats.totalWithLabel > 0) {
        throw new BadRequestException(
          '当前范围内订单面单均为 ZPL 格式，无法合并为 PDF，请改用 ZIP 拆分导出',
        );
      }
      throw new BadRequestException('当前范围内订单均未上传可用面单，无法执行导出');
    }

    const maxBytes = this.getMaxTotalBytes();
    if (stats.approxBytes > maxBytes) {
      const actualMb = (stats.approxBytes / (1024 * 1024)).toFixed(1);
      const limitMb = Math.round(maxBytes / (1024 * 1024));
      throw new BadRequestException(
        `当前范围内面单总体积约 ${actualMb} MB，超过单次导出上限（${limitMb} MB），请缩小范围分批导出`,
      );
    }

    return matched.length;
  }

  private async loadOrderedOrders(
    payload: ExportJobPayload,
    ctx: ResolvedExportContext,
    waveId: string | null,
  ): Promise<Array<{ id: string; orderNo: string; status: string; trackingNo: string | null }>> {
    const where = this.buildWhere(payload, ctx, waveId);

    if (waveId) {
      const rows = await this.prisma.waveOrder.findMany({
        where: {
          waveId,
          outboundOrder: where,
        },
        orderBy: [{ createdAt: 'asc' }, { outboundOrder: { orderNo: 'asc' } }],
        select: {
          outboundOrder: {
            select: { id: true, orderNo: true, status: true, trackingNo: true },
          },
        },
      });
      return rows.map((r) => r.outboundOrder);
    }

    return this.prisma.outboundOrder.findMany({
      where,
      orderBy: { orderNo: 'asc' },
      select: { id: true, orderNo: true, status: true, trackingNo: true },
    });
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format: 'PDF' | 'ZIP' = fileFormat === 'ZIP' ? 'ZIP' : 'PDF';
    const wave = await this.resolveWaveIfSpecified(payload, ctx);
    const orders = await this.loadOrderedOrders(payload, ctx, wave?.id ?? null);

    if (orders.length === 0) {
      throw new BadRequestException('当前筛选条件下无可导出订单');
    }

    const ext = extensionForFormat(format);
    const fileName = wave
      ? `labels-${sanitizeFilenameSegment(wave.waveNo)}.${ext}`
      : `labels-batch.${ext}`;

    const skipped: ExportJobSkippedItem[] = [];
    const recordSkip = (orderNo: string, reason: LabelSkipReason) => {
      skipped.push({ orderNo, reason });
    };

    if (format === 'PDF') {
      const { successCount, sizeBytes } = await this.writeMergedPdf(
        orders,
        targetFilePath,
        recordSkip,
        onProgress,
      );
      const resultPayload: ExportJobResultPayload = {
        successCount,
        skippedCount: skipped.length,
        skipped: skipped.slice(0, MAX_SKIPPED_STORED),
      };
      return {
        fileName,
        mimeType: MIME_TYPE_BY_FORMAT.PDF,
        rowCount: successCount,
        sizeBytes,
        resultJson: JSON.stringify(resultPayload),
      };
    }

    const { successCount, sizeBytes } = await this.writeIndividualZip(
      orders,
      targetFilePath,
      skipped,
      recordSkip,
      onProgress,
    );
    const resultPayload: ExportJobResultPayload = {
      successCount,
      skippedCount: skipped.length,
      skipped: skipped.slice(0, MAX_SKIPPED_STORED),
    };
    return {
      fileName,
      mimeType: MIME_TYPE_BY_FORMAT.ZIP,
      rowCount: successCount,
      sizeBytes,
      resultJson: JSON.stringify(resultPayload),
    };
  }

  private async writeMergedPdf(
    orders: Array<{ id: string; orderNo: string; status: string; trackingNo: string | null }>,
    targetFilePath: string,
    recordSkip: (orderNo: string, reason: LabelSkipReason) => void,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<{ successCount: number; sizeBytes: number }> {
    const mergedDoc = await PDFDocument.create();
    let successCount = 0;
    let processed = 0;

    for (const order of orders) {
      processed += 1;
      if (order.status === 'CANCELLED') {
        recordSkip(order.orderNo, 'CANCELLED');
        if (processed % 10 === 0) await onProgress(processed);
        continue;
      }

      const label = await this.prisma.orderLabel.findFirst({
        where: { outboundOrderId: order.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { format: true, contentBase64: true, objectKey: true, warehouseId: true },
      });
      if (!label) {
        recordSkip(order.orderNo, 'NO_LABEL');
        if (processed % 10 === 0) await onProgress(processed);
        continue;
      }

      const fmt = (label.format || '').toUpperCase();
      if (fmt === 'ZPL') {
        recordSkip(order.orderNo, 'ZPL_NOT_MERGEABLE');
        if (processed % 10 === 0) await onProgress(processed);
        continue;
      }

      const buf = await this.resolveLabelBuffer(label);
      if (!buf) {
        recordSkip(order.orderNo, 'CORRUPT');
        if (processed % 10 === 0) await onProgress(processed);
        continue;
      }

      try {
        if (fmt === 'PDF') {
          const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
          const pageIndices = srcDoc.getPageIndices();
          if (pageIndices.length === 0) {
            recordSkip(order.orderNo, 'CORRUPT');
          } else {
            const copied = await mergedDoc.copyPages(srcDoc, pageIndices);
            for (const p of copied) mergedDoc.addPage(p);
            successCount += 1;
          }
        } else if (fmt === 'PNG') {
          const img = await mergedDoc.embedPng(buf);
          const page = mergedDoc.addPage([THERMAL_4X6_WIDTH_PT, THERMAL_4X6_HEIGHT_PT]);
          const scale = Math.min(
            THERMAL_4X6_WIDTH_PT / img.width,
            THERMAL_4X6_HEIGHT_PT / img.height,
          );
          const drawW = img.width * scale;
          const drawH = img.height * scale;
          page.drawImage(img, {
            x: (THERMAL_4X6_WIDTH_PT - drawW) / 2,
            y: (THERMAL_4X6_HEIGHT_PT - drawH) / 2,
            width: drawW,
            height: drawH,
          });
          successCount += 1;
        } else {
          recordSkip(order.orderNo, 'CORRUPT');
        }
      } catch {
        recordSkip(order.orderNo, 'CORRUPT');
      }

      if (processed % 10 === 0) await onProgress(processed);
    }

    if (successCount === 0) {
      throw new BadRequestException('所有面单均已跳过或损坏，无法生成合并 PDF');
    }

    const pdfBytes = await mergedDoc.save();
    await fs.promises.writeFile(targetFilePath, pdfBytes);
    await onProgress(processed);
    return { successCount, sizeBytes: pdfBytes.byteLength };
  }

  private async writeIndividualZip(
    orders: Array<{ id: string; orderNo: string; status: string; trackingNo: string | null }>,
    targetFilePath: string,
    skipped: ExportJobSkippedItem[],
    recordSkip: (orderNo: string, reason: LabelSkipReason) => void,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<{ successCount: number; sizeBytes: number }> {
    const outStream = fs.createWriteStream(targetFilePath);
    const createArchiver =
      (archiver as unknown as { create?: (format: 'zip', opts?: archiver.ArchiverOptions) => archiver.Archiver }).create ??
      (archiver as unknown as { default?: (format: 'zip', opts?: archiver.ArchiverOptions) => archiver.Archiver }).default ??
      (archiver as unknown as (format: 'zip', opts?: archiver.ArchiverOptions) => archiver.Archiver);
    const archive = createArchiver('zip', { zlib: { level: 1 } });

    const done = new Promise<void>((resolve, reject) => {
      outStream.once('close', resolve);
      outStream.once('error', reject);
      archive.once('error', reject);
    });

    archive.pipe(outStream);

    let successCount = 0;
    let processed = 0;
    const usedNames = new Set<string>(['skipped-labels.txt']);

    try {
      for (const order of orders) {
        processed += 1;
        if (order.status === 'CANCELLED') {
          recordSkip(order.orderNo, 'CANCELLED');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }

        const label = await this.prisma.orderLabel.findFirst({
          where: { outboundOrderId: order.id },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { format: true, contentBase64: true, objectKey: true, warehouseId: true, trackingNo: true },
        });
        if (!label) {
          recordSkip(order.orderNo, 'NO_LABEL');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }

        const fmt = (label.format || '').toUpperCase();
        if (fmt !== 'PDF' && fmt !== 'PNG' && fmt !== 'ZPL') {
          recordSkip(order.orderNo, 'CORRUPT');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }

        const buf = await this.resolveLabelBuffer(label);
        if (!buf) {
          recordSkip(order.orderNo, 'CORRUPT');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }
        if (fmt === 'PDF' && !buf.subarray(0, 5).equals(PDF_MAGIC)) {
          recordSkip(order.orderNo, 'CORRUPT');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }
        if (fmt === 'PNG' && !buf.subarray(0, 4).equals(PNG_MAGIC)) {
          recordSkip(order.orderNo, 'CORRUPT');
          if (processed % 10 === 0) await onProgress(processed);
          continue;
        }

        const entryName = buildUniqueZipEntryName(
          order.orderNo,
          label.trackingNo || order.trackingNo,
          fmt.toLowerCase(),
          usedNames,
        );
        archive.append(buf, { name: entryName });
        successCount += 1;

        if (processed % 10 === 0) await onProgress(processed);
      }

      if (successCount === 0) {
        throw new BadRequestException('所有面单均已跳过或损坏，无法生成 ZIP 压缩包');
      }

      const skipLines = [
        `# Cherry WMS Batch Label Export Summary`,
        `# Succeeded: ${successCount}, Skipped: ${skipped.length}`,
        `orderNo\treason`,
        ...(skipped.length > 0 ? skipped.map((s) => `${s.orderNo}\t${s.reason}`) : ['(none)\t-']),
      ];
      archive.append(`${skipLines.join('\r\n')}\r\n`, { name: 'skipped-labels.txt' });

      await archive.finalize();
      await done;
      await onProgress(processed);

      const stat = await fs.promises.stat(targetFilePath);
      return { successCount, sizeBytes: stat.size };
    } catch (err) {
      archive.abort();
      if (!outStream.closed) {
        await new Promise<void>((resolve) => {
          outStream.once('close', () => resolve());
          outStream.once('error', () => resolve());
          outStream.destroy();
        });
      }
      await fs.promises.unlink(targetFilePath).catch(() => undefined);
      throw err;
    }
  }
}
