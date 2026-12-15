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
  { field: 'exceptionNo', header: '异常单号', isTextIdentifier: true },
  { field: 'orderNo', header: '关联出库单号', isTextIdentifier: true },
  { field: 'warehouseCode', header: '仓库编码' },
  { field: 'customerCode', header: '客户编码' },
  { field: 'customerName', header: '客户名称' },
  { field: 'stage', header: '异常阶段' },
  { field: 'type', header: '异常类型' },
  { field: 'carrier', header: '承运商' },
  { field: 'trackingNo', header: '运单号', isTextIdentifier: true },
  { field: 'reason', header: '异常原因' },
  { field: 'status', header: '处理状态' },
  { field: 'resolutionAction', header: '处理动作' },
  { field: 'resolution', header: '处理说明' },
  { field: 'claimAmount', header: '理赔金额' },
  { field: 'resolvedBy', header: '处理人' },
  { field: 'resolvedAt', header: '处理时间' },
  { field: 'createdAt', header: '创建时间' },
];

function parseDateBound(raw: unknown, isEnd: boolean): Date | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  const iso = s.length <= 10 ? `${s}T${isEnd ? '23:59:59.999' : '00:00:00.000'}Z` : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

@Injectable()
export class OutboundExceptionExportHandler implements ExportHandler {
  readonly entityType = 'OUTBOUND_EXCEPTION' as const;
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
    const where: Record<string, unknown> = {};

    if (ctx.warehouseId) {
      where.outboundOrder = { warehouseId: ctx.warehouseId };
    } else if (typeof f.warehouseId === 'string' && f.warehouseId.trim()) {
      where.outboundOrder = { warehouseId: f.warehouseId.trim() };
    }

    if (Array.isArray(payload.selectedIds) && payload.selectedIds.length > 0) {
      where.id = {
        in: payload.selectedIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0),
      };
    }
    if (typeof f.status === 'string' && f.status.trim()) where.status = f.status.trim();
    if (typeof f.stage === 'string' && f.stage.trim()) where.stage = f.stage.trim();
    if (typeof f.type === 'string' && f.type.trim()) where.type = f.type.trim();

    const q = (typeof f.q === 'string' && f.q.trim()) || (typeof f.keyword === 'string' && f.keyword.trim()) || '';
    if (q) {
      where.OR = [
        { exceptionNo: { contains: q, mode: 'insensitive' } },
        { reason: { contains: q, mode: 'insensitive' } },
        { outboundOrder: { orderNo: { contains: q, mode: 'insensitive' } } },
        { outboundOrder: { trackingNo: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const startDate = parseDateBound(f.startDate, false);
    const endDate = parseDateBound(f.endDate, true);
    if (startDate || endDate) {
      where.createdAt = {
        ...(startDate ? { gte: startDate } : {}),
        ...(endDate ? { lte: endDate } : {}),
      };
    }

    return where;
  }

  async count(payload: ExportJobPayload, ctx: ResolvedExportContext): Promise<number> {
    const where = this.buildWhere(payload, ctx);
    return this.prisma.outboundException.count({ where: where as any });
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
      sheetName: 'Outbound Exceptions',
      columns: COLUMNS,
      produceRows: async (emit) => {
        let cursorId: string | undefined;
        let emitted = 0;

        while (true) {
          const batch = await this.prisma.outboundException.findMany({
            where: where as any,
            orderBy: { id: 'asc' },
            take: BATCH_SIZE,
            ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
            include: {
              outboundOrder: {
                select: {
                  orderNo: true,
                  carrier: true,
                  trackingNo: true,
                  warehouse: { select: { code: true } },
                  customer: { select: { code: true, name: true } },
                },
              },
            },
          });
          if (batch.length === 0) break;

          for (const ex of batch) {
            await emit({
              exceptionNo: ex.exceptionNo,
              orderNo: ex.outboundOrder?.orderNo ?? '',
              warehouseCode: ex.outboundOrder?.warehouse?.code ?? '',
              customerCode: ex.outboundOrder?.customer?.code ?? '',
              customerName: ex.outboundOrder?.customer?.name ?? '',
              stage: ex.stage ?? 'PRE_SHIP',
              type: ex.type,
              carrier: ex.outboundOrder?.carrier ?? '',
              trackingNo: ex.outboundOrder?.trackingNo ?? '',
              reason: ex.reason ?? '',
              status: ex.status,
              resolutionAction: ex.resolutionAction ?? '',
              resolution: ex.resolution ?? '',
              claimAmount: ex.claimAmount !== null && ex.claimAmount !== undefined ? Number(ex.claimAmount) : '',
              resolvedBy: ex.resolvedBy ?? '',
              resolvedAt: formatExportTimestamp(ex.resolvedAt, ctx.timezone),
              createdAt: formatExportTimestamp(ex.createdAt, ctx.timezone),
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
      fileName: `outbound-exceptions.${ext}`,
      mimeType: MIME_TYPE_BY_FORMAT[format],
      rowCount,
      sizeBytes,
    };
  }
}
