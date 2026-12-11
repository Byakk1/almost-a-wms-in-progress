import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateExportTemplateDto,
  CreateOrderExportJobDto,
  UpdateExportTemplateDto,
} from './dto/export.dto';
import type { Actor } from '../users/users.service';

export interface ExportColumnDef {
  field: string;
  header: string;
  level?: 'ORDER' | 'LINE';
}

export const ORDER_EXPORT_FIELDS: readonly ExportColumnDef[] = [
  // ─── Order & Reference Identifiers ───────────────────
  { field: 'orderNo', header: 'W.H. Order No. (仓库出库单号)', level: 'ORDER' },
  { field: 'platformRef', header: 'Order No. (平台订单号)', level: 'ORDER' },
  { field: 'customerRef', header: 'Client Ref No. (客户参考号)', level: 'ORDER' },
  { field: 'inboundOrderNo', header: 'Inbound Order No. (关联入库单号)', level: 'ORDER' },
  { field: 'status', header: '状态', level: 'ORDER' },
  // ─── Customer & Shipper ──────────────────────────────
  { field: 'customerCode', header: '客户编码', level: 'ORDER' },
  { field: 'customerName', header: '客户名称', level: 'ORDER' },
  { field: 'shipperId', header: 'ShipperID (发货人ID)', level: 'ORDER' },
  { field: 'shipperNameZh', header: 'ShipperName(CN) (发货人中文名)', level: 'ORDER' },
  { field: 'shipperNameEn', header: 'ShipperName(EN) (发货人英文名)', level: 'ORDER' },
  // ─── Warehouse, Source & Fulfillment ─────────────────
  { field: 'warehouseCode', header: 'Warehouse Code (仓库编码)', level: 'ORDER' },
  { field: 'warehouseAddress', header: 'Warehouse Address (仓库地址)', level: 'ORDER' },
  { field: 'platformCode', header: 'Platform (销售平台)', level: 'ORDER' },
  { field: 'platformBatchNo', header: '平台发货批次', level: 'ORDER' },
  { field: 'orderSource', header: 'Order Source (订单来源)', level: 'ORDER' },
  { field: 'pickingType', header: 'Picking Type (拣货类型)', level: 'ORDER' },
  // ─── Logistics, Tracking & Multi-Package ─────────────
  { field: 'serviceName', header: 'Service Name (物流服务名)', level: 'ORDER' },
  { field: 'carrier', header: '承运商', level: 'ORDER' },
  { field: 'trackingNo', header: 'Tracking No. (主跟踪号)', level: 'ORDER' },
  { field: 'trackingNo1', header: 'Tracking No.1 (副跟踪号)', level: 'ORDER' },
  { field: 'multiPackage', header: 'Multiple Package Shipment (是否多包裹)', level: 'ORDER' },
  // ─── Consignee ───────────────────────────────────────
  { field: 'recipientName', header: '收件人', level: 'ORDER' },
  { field: 'recipientCountry', header: 'Consignee Country (收件国家)', level: 'ORDER' },
  { field: 'recipientProvince', header: 'Consignee Province/State (收件省/州)', level: 'ORDER' },
  { field: 'recipientCity', header: 'Consignee City (收件城市)', level: 'ORDER' },
  { field: 'recipientZip', header: 'Consignee Zip Code (收件邮编)', level: 'ORDER' },
  { field: 'recipientAddress1', header: '收件地址', level: 'ORDER' },
  // ─── Order-Level Summable Metrics (Fee / Weight / Volume / Qty) ─
  { field: 'fee', header: 'Fee (预估/订单费用)', level: 'ORDER' },
  { field: 'productTotalQty', header: 'Product Total Quantity (商品总件数)', level: 'ORDER' },
  { field: 'totalWeightKg', header: 'Product Total Weight(KG) (商品预估总重)', level: 'ORDER' },
  { field: 'totalVolumeCbm', header: 'Product Total Volume(CBM) (商品预估总体积)', level: 'ORDER' },
  { field: 'packageActualWeight', header: 'Package Actual Weight (包裹实重KG)', level: 'ORDER' },
  { field: 'packageBillingWeight', header: 'Package Actual Billing Weight (包裹计费重KG)', level: 'ORDER' },
  { field: 'packageActualVolume', header: 'Package Actual Volume (包裹实体积CBM)', level: 'ORDER' },
  // ─── Order Summary & Timestamps ──────────────────────
  { field: 'skuSummary', header: 'SKU明细汇总', level: 'ORDER' },
  { field: 'createdAt', header: 'Created Time (创建时间)', level: 'ORDER' },
  { field: 'submittedAt', header: 'Submission Time (提交时间)', level: 'ORDER' },
  { field: 'shippedAt', header: 'Outbound Time (出库签出时间)', level: 'ORDER' },
  // ─── Line-Item Fields (11 fields, expanded in LINE_DETAIL mode) ─
  { field: 'skuNumber', header: 'SKU Number (商品SKU编码)', level: 'LINE' },
  { field: 'externalSkuId', header: 'SKU ID (外部SKU ID)', level: 'LINE' },
  { field: 'nameZh', header: 'Name(CN) (中文品名)', level: 'LINE' },
  { field: 'nameEn', header: 'Name(En) (英文品名)', level: 'LINE' },
  { field: 'requiredQty', header: 'Quantity (订单需求数量)', level: 'LINE' },
  { field: 'shippedQty', header: 'Outbound Quantity (实际出库数量)', level: 'LINE' },
  { field: 'declaredValue', header: 'Declare Value (申报价值)', level: 'LINE' },
  { field: 'currency', header: 'Currency (申报币种)', level: 'LINE' },
  { field: 'hasShippingBag', header: 'Shipping Bag Packed (自带物流袋)', level: 'LINE' },
  { field: 'productWeight', header: 'Product Weight (单品重量)', level: 'LINE' },
  { field: 'weightUnit', header: 'Weight Unit (重量单位)', level: 'LINE' },
] as const;

const ALLOWED_FIELDS = new Set(ORDER_EXPORT_FIELDS.map((c) => c.field));
const LINE_LEVEL_FIELDS = new Set(
  ORDER_EXPORT_FIELDS.filter((c) => c.level === 'LINE').map((c) => c.field),
);
/**
 * Order-level summable columns blanked out on the 2nd+ item row in LINE_DETAIL
 * mode so Excel SUM() never double-counts order freight, weight, volume, or totals.
 */
const ORDER_SUMMABLE_FIELDS = new Set([
  'fee',
  'productTotalQty',
  'totalWeightKg',
  'totalVolumeCbm',
  'packageActualWeight',
  'packageBillingWeight',
  'packageActualVolume',
]);

export function escapeCsvCell(raw: unknown): string {
  let str = raw === null || raw === undefined ? '' : String(raw);
  // Neutralize Excel formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

@Injectable()
export class ExportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  listAvailableFields() {
    return ORDER_EXPORT_FIELDS;
  }

  async listTemplates() {
    const rows = await this.prisma.orderExportTemplate.findMany({
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    });
    return rows.map((r) => ({
      ...r,
      columns: JSON.parse(r.columnsJson) as ExportColumnDef[],
    }));
  }

  private validateColumns(columns: ExportColumnDef[]) {
    if (!columns || columns.length === 0) {
      throw new BadRequestException('导出模板至少需要包含一个字段列');
    }
    for (const c of columns) {
      if (!ALLOWED_FIELDS.has(c.field)) {
        throw new BadRequestException(`不支持的导出字段：${c.field}`);
      }
    }
  }

  async createTemplate(dto: CreateExportTemplateDto, actor?: Actor) {
    this.validateColumns(dto.columns);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          await tx.orderExportTemplate.updateMany({
            where: { isDefault: true },
            data: { isDefault: false },
          });
        }
        const created = await tx.orderExportTemplate.create({
          data: {
            name: dto.name.trim(),
            entityType: 'OUTBOUND_ORDER',
            columnsJson: JSON.stringify(dto.columns),
            isDefault: Boolean(dto.isDefault),
            createdBy: actor?.sub ?? null,
          },
        });
        return { ...created, columns: dto.columns };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`导出模板「${dto.name.trim()}」已存在`);
      }
      throw err;
    }
  }

  async updateTemplate(id: string, dto: UpdateExportTemplateDto) {
    const existing = await this.prisma.orderExportTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('导出模板不存在');
    if (dto.columns) this.validateColumns(dto.columns);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.orderExportTemplate.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.orderExportTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.columns !== undefined ? { columnsJson: JSON.stringify(dto.columns) } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        },
      });
      return { ...updated, columns: JSON.parse(updated.columnsJson) as ExportColumnDef[] };
    });
  }

  async deleteTemplate(id: string) {
    const existing = await this.prisma.orderExportTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('导出模板不存在');
    await this.prisma.orderExportTemplate.delete({ where: { id } });
    return { id, deleted: true };
  }

  async listJobs() {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.exportJob.findMany({
      where: scope ? { OR: [{ warehouseId: scope }, { warehouseId: null }] } : {},
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        jobNo: true,
        warehouseId: true,
        entityType: true,
        templateId: true,
        fileName: true,
        status: true,
        rowCount: true,
        errorMessage: true,
        createdBy: true,
        createdAt: true,
        completedAt: true,
      },
    });
  }

  async createOrderExportJob(dto: CreateOrderExportJobDto, actor?: Actor) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) {
      throw new BadRequestException('当前账号未分配所属仓库，无法导出订单');
    }

    let customColumns: ExportColumnDef[] | null = null;
    if (dto.templateId?.trim()) {
      const tpl = await this.prisma.orderExportTemplate.findUnique({
        where: { id: dto.templateId.trim() },
      });
      if (!tpl) throw new NotFoundException('指定的导出模板不存在');
      customColumns = JSON.parse(tpl.columnsJson) as ExportColumnDef[];
    }

    const templateHasLineFields =
      customColumns?.some((c) => LINE_LEVEL_FIELDS.has(c.field)) ?? false;
    const exportMode: 'ORDER_SUMMARY' | 'LINE_DETAIL' =
      dto.exportMode ?? (templateHasLineFields ? 'LINE_DETAIL' : 'ORDER_SUMMARY');

    const columns: ExportColumnDef[] =
      customColumns ??
      (exportMode === 'LINE_DETAIL'
        ? ORDER_EXPORT_FIELDS.filter((c) => c.field !== 'skuSummary')
        : ORDER_EXPORT_FIELDS.filter((c) => c.level !== 'LINE'));

    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (dto.status?.trim()) where.status = dto.status.trim();
    if (dto.carrier?.trim()) where.carrier = dto.carrier.trim();
    if (dto.platformBatchNo?.trim()) where.platformBatchNo = dto.platformBatchNo.trim();
    const q = dto.q?.trim();
    if (q) {
      where.OR = [
        { orderNo: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { customerRef: { contains: q, mode: 'insensitive' } },
        { platformRef: { contains: q, mode: 'insensitive' } },
      ];
    }

    const orders = await this.prisma.outboundOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 5000,
      include: {
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true, address: true } },
        items: {
          include: {
            product: {
              select: {
                sku: true,
                externalSkuId: true,
                nameZh: true,
                nameEn: true,
                declaredValue: true,
                currency: true,
                hasShippingBag: true,
                weight: true,
                weightUnit: true,
              },
            },
          },
        },
      },
    });

    const headerLine = columns.map((c) => escapeCsvCell(c.header)).join(',');
    const dataLines: string[] = [];

    for (const o of orders) {
      const items = o.items ?? [];
      const productTotalQty = items.reduce((sum, it) => sum + (it.requiredQty ?? 0), 0);
      const baseOrderRow: Record<string, unknown> = {
        orderNo: o.orderNo,
        platformRef: o.platformRef ?? '',
        customerRef: o.customerRef ?? '',
        inboundOrderNo: o.inboundOrderNo ?? '',
        status: o.status,
        customerCode: o.customer?.code ?? '',
        customerName: o.customer?.name ?? '',
        shipperId: o.shipperId ?? '',
        shipperNameZh: o.shipperNameZh ?? '',
        shipperNameEn: o.shipperNameEn ?? '',
        warehouseCode: o.warehouse?.code ?? '',
        warehouseAddress: o.warehouse?.address ?? '',
        platformCode: o.platformCode ?? '',
        platformBatchNo: o.platformBatchNo ?? '',
        orderSource: o.orderSource ?? '',
        pickingType: o.pickingType ?? '',
        serviceName: o.serviceName ?? '',
        carrier: o.carrier ?? '',
        trackingNo: o.trackingNo ?? '',
        trackingNo1: o.trackingNo1 ?? '',
        multiPackage: o.multiPackage ? 'Y' : 'N',
        recipientName: o.recipientName ?? '',
        recipientCountry: o.recipientCountry ?? '',
        recipientProvince: o.recipientProvince ?? '',
        recipientCity: o.recipientCity ?? '',
        recipientZip: o.recipientZip ?? '',
        recipientAddress1: o.recipientAddress1 ?? '',
        fee: o.fee ?? '',
        productTotalQty,
        totalWeightKg: o.totalWeightKg ?? '',
        totalVolumeCbm: o.totalVolumeCbm ?? '',
        packageActualWeight: o.packageActualWeight ?? '',
        packageBillingWeight: o.packageBillingWeight ?? '',
        packageActualVolume: o.packageActualVolume ?? '',
        skuSummary: items.map((it) => `${it.product?.sku ?? ''}x${it.requiredQty}`).join('; '),
        createdAt: o.createdAt ? o.createdAt.toISOString() : '',
        submittedAt: o.submittedAt ? o.submittedAt.toISOString() : '',
        shippedAt: o.shippedAt ? o.shippedAt.toISOString() : '',
      };

      if (exportMode === 'LINE_DETAIL' && items.length > 0) {
        items.forEach((it, idx) => {
          const lineRow: Record<string, unknown> = {
            ...baseOrderRow,
            skuNumber: it.product?.sku ?? '',
            externalSkuId: it.product?.externalSkuId ?? '',
            nameZh: it.product?.nameZh ?? '',
            nameEn: it.product?.nameEn ?? '',
            requiredQty: it.requiredQty,
            shippedQty: it.shippedQty ?? 0,
            declaredValue: it.declaredValue ?? it.product?.declaredValue ?? '',
            currency: it.currency ?? it.product?.currency ?? '',
            hasShippingBag: it.product?.hasShippingBag ? 'Y' : 'N',
            productWeight: it.product?.weight ?? '',
            weightUnit: it.product?.weightUnit ?? '',
          };
          if (idx > 0) {
            for (const key of ORDER_SUMMABLE_FIELDS) {
              lineRow[key] = '';
            }
          }
          dataLines.push(columns.map((c) => escapeCsvCell(lineRow[c.field])).join(','));
        });
      } else {
        const first = items[0];
        const summaryRow: Record<string, unknown> = {
          ...baseOrderRow,
          skuNumber: first?.product?.sku ?? '',
          externalSkuId: first?.product?.externalSkuId ?? '',
          nameZh: first?.product?.nameZh ?? '',
          nameEn: first?.product?.nameEn ?? '',
          requiredQty: first ? first.requiredQty : '',
          shippedQty: first ? (first.shippedQty ?? 0) : '',
          declaredValue: first ? (first.declaredValue ?? first.product?.declaredValue ?? '') : '',
          currency: first ? (first.currency ?? first.product?.currency ?? '') : '',
          hasShippingBag: first ? (first.product?.hasShippingBag ? 'Y' : 'N') : '',
          productWeight: first?.product?.weight ?? '',
          weightUnit: first?.product?.weightUnit ?? '',
        };
        dataLines.push(columns.map((c) => escapeCsvCell(summaryRow[c.field])).join(','));
      }
    }
    const csvContent = `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export_job_no'))`;
      const prefix = dailyPrefix('EXP');
      const last = await tx.exportJob.findFirst({
        where: { jobNo: { startsWith: prefix } },
        orderBy: { jobNo: 'desc' },
        select: { jobNo: true },
      });
      const jobNo = nextDocNo(prefix, last?.jobNo ?? null);
      const modeSuffix = exportMode === 'LINE_DETAIL' ? 'lines' : 'orders';
      const fileName = `${jobNo}-outbound-${modeSuffix}.csv`;
      const job = await tx.exportJob.create({
        data: {
          jobNo,
          warehouseId: scope ?? null,
          entityType: 'OUTBOUND_ORDER',
          templateId: dto.templateId?.trim() || null,
          fileName,
          status: 'COMPLETED',
          rowCount: dataLines.length,
          csvContent,
          createdBy: actor?.sub ?? null,
          completedAt: new Date(),
        },
        select: {
          id: true,
          jobNo: true,
          fileName: true,
          status: true,
          rowCount: true,
          createdAt: true,
          completedAt: true,
        },
      });
      await this.opLog.log(
        {
          entityType: 'EXPORT_JOB',
          entityId: job.id,
          action: 'CREATE',
          afterData: {
            jobNo: job.jobNo,
            exportMode,
            orderCount: orders.length,
            rowCount: job.rowCount,
            fileName: job.fileName,
          },
          description: `生成订单异步导出任务 ${job.jobNo}（${exportMode === 'LINE_DETAIL' ? '明细行模式' : '订单汇总模式'}，${job.rowCount} 行）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return job;
    });

    return created;
  }

  async getJobDownload(id: string) {
    const job = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('导出任务不存在');
    if (job.warehouseId) assertWarehouseAccess(job.warehouseId);
    if (job.status !== 'COMPLETED' || job.csvContent === null) {
      throw new BadRequestException('导出任务尚未完成或无内容可下载');
    }
    return { fileName: job.fileName, csvContent: job.csvContent };
  }
}
