import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  extensionForFormat,
  MIME_TYPE_BY_FORMAT,
  type ExportColumnSpec,
  type ExportFileFormat,
  type ExportHandler,
  type ExportJobPayload,
  type ResolvedExportContext,
  type StreamWriteResult,
} from '../export.types';
import { formatExportTimestamp, writeTabularExport } from '../spreadsheet.util';

const BATCH_SIZE = 1000;

const COLUMNS: readonly ExportColumnSpec[] = [
  { field: 'countNo', header: '盘点单号', isTextIdentifier: true },
  { field: 'warehouseCode', header: '仓库编码' },
  { field: 'countType', header: '盘点类型' },
  { field: 'blind', header: '盲盘' },
  { field: 'countStatus', header: '盘点单状态' },
  { field: 'locationCode', header: '库位编码' },
  { field: 'zone', header: '库区' },
  { field: 'customerCode', header: '客户编码' },
  { field: 'customerName', header: '客户名称' },
  { field: 'sku', header: 'SKU', isTextIdentifier: true },
  { field: 'productName', header: '品名' },
  { field: 'batchNo', header: '批次号', isTextIdentifier: true },
  { field: 'snapshotQty', header: '系统快照数' },
  { field: 'movementSinceStart', header: '盘点期变动' },
  { field: 'countedQty', header: '初盘数' },
  { field: 'recountQty', header: '复盘数' },
  { field: 'finalQty', header: '最终数' },
  { field: 'varianceQty', header: '差异数' },
  { field: 'lineStatus', header: '明细状态' },
  { field: 'countedBy', header: '盘点人' },
  { field: 'countedAt', header: '盘点时间' },
  { field: 'note', header: '备注' },
];

@Injectable()
export class StockCountExportHandler implements ExportHandler {
  readonly entityType = 'STOCK_COUNT' as const;
  readonly allowedRoles = [
    'SUPER_ADMIN',
    'WAREHOUSE_ADMIN',
    'OPERATOR',
    'CUSTOMER_SERVICE',
  ] as const;
  readonly supportedFormats = ['XLSX', 'CSV'] as const;
  readonly maxRows = 50_000;

  constructor(private readonly prisma: PrismaService) {}

  buildWhere(payload: ExportJobPayload, ctx: ResolvedExportContext): Record<string, unknown> {
    const f = payload.filters ?? {};
    const countWhere: Record<string, unknown> = {};

    if (ctx.warehouseId) {
      countWhere.warehouseId = ctx.warehouseId;
    } else if (typeof f.warehouseId === 'string' && f.warehouseId.trim()) {
      countWhere.warehouseId = f.warehouseId.trim();
    }

    if (typeof f.status === 'string' && f.status.trim()) {
      countWhere.status = f.status.trim();
    }
    if (typeof f.type === 'string' && f.type.trim()) {
      countWhere.type = f.type.trim();
    }
    if (typeof f.stockCountId === 'string' && f.stockCountId.trim()) {
      countWhere.id = f.stockCountId.trim();
    } else if (Array.isArray(payload.selectedIds) && payload.selectedIds.length > 0) {
      countWhere.id = {
        in: payload.selectedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0),
      };
    }

    return Object.keys(countWhere).length > 0 ? { stockCount: countWhere } : {};
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const where = this.buildWhere(payload, ctx);
    return this.prisma.stockCountLine.count({ where: where as any });
  }

  async writeToFile(
    payload: ExportJobPayload,
    fileFormat: ExportFileFormat,
    ctx: ResolvedExportContext,
    targetFilePath: string,
    onProgress: (processedRows: number) => Promise<void>,
  ): Promise<StreamWriteResult> {
    const format = fileFormat === 'XLSX' ? 'XLSX' : 'CSV';
    const where = this.buildWhere(payload, ctx);

    const { rowCount, sizeBytes } = await writeTabularExport({
      targetFilePath,
      fileFormat: format,
      sheetName: 'Stock Counts',
      columns: COLUMNS,
      produceRows: async (emit) => {
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.stockCountLine.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              stockCount: {
                select: {
                  countNo: true,
                  type: true,
                  blind: true,
                  status: true,
                  warehouse: { select: { code: true } },
                },
              },
              location: { select: { code: true, zone: true } },
              product: { select: { sku: true, name: true } },
              customer: { select: { code: true, name: true } },
            },
          });
          if (batch.length === 0) break;

          for (const line of batch) {
            // Security invariant (matches StockCountsService.detail): never expose
            // system snapshot / variance to OPERATOR on an unapproved blind count.
            const maskBlind =
              line.stockCount.blind &&
              ctx.actorRole === 'OPERATOR' &&
              line.stockCount.status !== 'APPROVED';

            await emit({
              countNo: line.stockCount.countNo,
              warehouseCode: line.stockCount.warehouse.code,
              countType: line.stockCount.type,
              blind: line.stockCount.blind ? 'Y' : 'N',
              countStatus: line.stockCount.status,
              locationCode: line.location.code,
              zone: line.location.zone ?? '',
              customerCode: line.customer.code,
              customerName: line.customer.name,
              sku: line.product.sku,
              productName: line.product.name,
              batchNo: line.batchNo ?? '',
              snapshotQty: maskBlind ? '' : line.snapshotQty,
              movementSinceStart: maskBlind ? '' : line.movementSinceStart,
              countedQty: line.countedQty ?? '',
              recountQty: line.recountQty ?? '',
              finalQty: line.finalQty ?? '',
              varianceQty: maskBlind ? '' : (line.varianceQty ?? ''),
              lineStatus: line.status,
              countedBy: line.countedBy ?? '',
              countedAt: formatExportTimestamp(line.countedAt, ctx.timezone),
              note: line.note ?? '',
            });
            emitted += 1;
            if (emitted % 1000 === 0) await onProgress(emitted);
          }

          cursorId = batch[batch.length - 1].id;
          if (batch.length < BATCH_SIZE) break;
        }
      },
    });

    const ext = extensionForFormat(format);
    return {
      fileName: `stock-counts.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
