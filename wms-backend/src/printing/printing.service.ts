import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { CarriersService } from '../carriers/carriers.service';
import { EvidenceStorageService } from '../evidence/evidence-storage.service';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreatePrinterProfileDto,
  PrintDocumentDto,
  SyncOrderLabelDto,
  UpdatePrinterProfileDto,
} from './dto/printing.dto';
import type { Actor } from '../users/users.service';

function escHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Injectable()
export class PrintingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly carriers: CarriersService,
    @Optional() private readonly evidenceStorage?: EvidenceStorageService,
  ) {}

  async listPrinters(includeInactive = false) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.printerProfile.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(includeInactive ? {} : { isActive: true }),
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      include: { warehouse: { select: { id: true, code: true, name: true } } },
    });
  }

  async createPrinter(dto: CreatePrinterProfileDto, actor?: Actor) {
    let warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      const first = await this.prisma.warehouse.findFirst({
        where: { isActive: true },
        orderBy: { code: 'asc' },
        select: { id: true },
      });
      if (!first) throw new BadRequestException('暂无可用仓库');
      warehouseId = first.id;
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.printerProfile.updateMany({
          where: { warehouseId, isDefault: true },
          data: { isDefault: false },
        });
      }
      const created = await tx.printerProfile.create({
        data: {
          warehouseId,
          name: dto.name.trim(),
          printerType: dto.printerType ?? 'ZPL',
          paperSize: dto.paperSize ?? '4x6',
          endpoint: dto.endpoint?.trim() || null,
          isDefault: Boolean(dto.isDefault),
          isActive: true,
        },
      });
      await this.opLog.log(
        {
          entityType: 'PRINTER_PROFILE',
          entityId: created.id,
          action: 'CREATE',
          afterData: { name: created.name, printerType: created.printerType, paperSize: created.paperSize },
          description: `新增打印机配置「${created.name}」`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  async updatePrinter(id: string, dto: UpdatePrinterProfileDto, actor?: Actor) {
    const existing = await this.prisma.printerProfile.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('打印机配置不存在');
    assertWarehouseAccess(existing.warehouseId);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.printerProfile.updateMany({
          where: { warehouseId: existing.warehouseId, isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.printerProfile.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.printerType !== undefined ? { printerType: dto.printerType } : {}),
          ...(dto.paperSize !== undefined ? { paperSize: dto.paperSize } : {}),
          ...(dto.endpoint !== undefined ? { endpoint: dto.endpoint.trim() || null } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      await this.opLog.log(
        {
          entityType: 'PRINTER_PROFILE',
          entityId: id,
          action: 'UPDATE',
          afterData: { name: updated.name, isActive: updated.isActive, isDefault: updated.isDefault },
          description: `更新打印机配置「${updated.name}」`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return updated;
    });
  }

  async deletePrinter(id: string, actor?: Actor) {
    const existing = await this.prisma.printerProfile.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('打印机配置不存在');
    assertWarehouseAccess(existing.warehouseId);
    await this.prisma.$transaction(async (tx) => {
      await tx.printerProfile.delete({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'PRINTER_PROFILE',
          entityId: id,
          action: 'DELETE',
          beforeData: { name: existing.name },
          description: `删除打印机配置「${existing.name}」`,
          operatorId: actor?.sub,
        },
        tx,
      );
    });
    return { id, deleted: true };
  }

  async listLogs(query: { docType?: string; q?: string; page?: number; pageSize?: number }) {
    const scope = scopedWarehouseId();
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    if (scope === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }

    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.docType?.trim()) where.docType = query.docType.trim();
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { entityNo: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { printerName: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.printLog.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: { warehouse: { select: { id: true, code: true, name: true } } },
      }),
      this.prisma.printLog.count({ where }),
    ]);

    return { data: rows, pagination: { page, pageSize, total } };
  }

  async printDocument(dto: PrintDocumentDto, actor?: Actor) {
    const format = dto.format ?? 'HTML';

    if (dto.docType === 'SCAN_FORM' || dto.docType === 'MANIFEST') {
      const manifest = dto.entityId?.trim()
        ? await this.prisma.shipmentManifest.findUnique({
            where: { id: dto.entityId.trim() },
            include: { items: true, warehouse: true },
          })
        : dto.queryCode?.trim()
          ? await this.prisma.shipmentManifest.findUnique({
              where: { manifestNo: dto.queryCode.trim() },
              include: { items: true, warehouse: true },
            })
          : null;

      if (!manifest) throw new NotFoundException('交接总单不存在');
      assertWarehouseAccess(manifest.warehouseId);

      const prevCount = await this.prisma.printLog.count({
        where: { entityType: 'SHIPMENT_MANIFEST', entityId: manifest.id, docType: dto.docType },
      });
      const reprintCount = prevCount + 1;
      if (reprintCount > 1 && !dto.reason?.trim()) {
        throw new BadRequestException('重打单据必须填写重打原因');
      }

      const scanForm = this.renderScanForm(manifest);
      const log = await this.prisma.printLog.create({
        data: {
          warehouseId: manifest.warehouseId,
          docType: dto.docType,
          entityType: 'SHIPMENT_MANIFEST',
          entityId: manifest.id,
          entityNo: manifest.manifestNo,
          printerName: dto.printerName?.trim() || 'Default Printer',
          format,
          reprintCount,
          reason: dto.reason?.trim() || null,
          printedBy: actor?.sub ?? null,
        },
      });
      return {
        log,
        reprintCount,
        format,
        payload: format === 'ZPL' ? scanForm.zpl : scanForm.html,
        entityNo: manifest.manifestNo,
      };
    }

    // Order-based document: SHIPPING_LABEL | PICK_LIST | PACKING_SLIP
    const order = dto.entityId?.trim()
      ? await this.prisma.outboundOrder.findUnique({
          where: { id: dto.entityId.trim() },
          include: {
            customer: { select: { code: true, name: true } },
            items: { include: { product: { select: { sku: true, name: true } } } },
            labels: { orderBy: { createdAt: 'desc' }, take: 1 },
          },
        })
      : dto.queryCode?.trim()
        ? await this.prisma.outboundOrder.findFirst({
            where: {
              OR: [{ orderNo: dto.queryCode.trim() }, { trackingNo: dto.queryCode.trim() }],
            },
            include: {
              customer: { select: { code: true, name: true } },
              items: { include: { product: { select: { sku: true, name: true } } } },
              labels: { orderBy: { createdAt: 'desc' }, take: 1 },
            },
          })
        : null;

    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);

    const prevCount = await this.prisma.printLog.count({
      where: { entityType: 'OUTBOUND_ORDER', entityId: order.id, docType: dto.docType },
    });
    const reprintCount = prevCount + 1;
    if (reprintCount > 1 && !dto.reason?.trim()) {
      throw new BadRequestException('重打单据必须填写重打原因');
    }

    let payload = '';
    let resolvedFormat: string = format;
    const latestLabel = order.labels?.[0];

    let labelBase64: string | null = latestLabel?.contentBase64 ?? null;
    if (!labelBase64 && latestLabel?.objectKey && this.evidenceStorage) {
      const expectedPrefix = `labels/${order.warehouseId}/`;
      if (
        !latestLabel.objectKey.startsWith(expectedPrefix) ||
        latestLabel.objectKey.includes('..') ||
        latestLabel.objectKey.includes('\\')
      ) {
        throw new BadRequestException('面单对象存储路径无效或不属于当前仓库，拒绝读取');
      }
      const buf = await this.evidenceStorage.getBuffer(latestLabel.objectKey);
      labelBase64 = buf.toString('base64');
    }

    if (dto.docType === 'SHIPPING_LABEL' && latestLabel && labelBase64 && format !== 'HTML') {
      resolvedFormat = latestLabel.format;
      payload =
        latestLabel.format === 'ZPL'
          ? Buffer.from(labelBase64, 'base64').toString('utf8')
          : labelBase64;
    } else if (format === 'ZPL') {
      payload = [
        '^XA',
        `^FO40,30^A0N,34,34^FD${dto.docType} - ${order.carrier ?? 'STANDARD'}^FS`,
        `^FO40,78^A0N,26,26^FDOrder: ${order.orderNo}^FS`,
        `^FO40,112^A0N,24,24^FDTo: ${order.recipientName ?? 'RECIPIENT'} (${order.recipientCountry ?? ''} ${order.recipientProvince ?? ''} ${order.recipientZip ?? ''})^FS`,
        `^FO40,148^A0N,22,22^FDAddr: ${order.recipientAddress1 ?? ''}^FS`,
        `^FO40,190^BY2^BCN,80,Y,N,N^FD${order.trackingNo ?? order.orderNo}^FS`,
        '^XZ',
      ].join('\n');
    } else {
      const itemsHtml = order.items
        .map(
          (it) =>
            `<tr><td>${escHtml(it.product.sku)}</td><td>${escHtml(it.product.name)}</td><td style="text-align:right">${it.requiredQty}</td></tr>`,
        )
        .join('');
      payload = `<!doctype html><html><head><meta charset="utf-8"><title>${escHtml(order.orderNo)}</title><style>body{font-family:sans-serif;padding:16px;color:#111}h2{margin:0 0 8px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #ccc;padding:6px;font-size:12px}.meta{font-size:13px;line-height:1.6}</style></head><body><h2>${escHtml(dto.docType)} · ${escHtml(order.orderNo)}</h2><div class="meta"><b>Carrier:</b> ${escHtml(order.carrier ?? '—')} | <b>Tracking:</b> ${escHtml(order.trackingNo ?? '—')}<br/><b>Customer:</b> ${escHtml(order.customer.name)} (${escHtml(order.customer.code)})<br/><b>Recipient:</b> ${escHtml(order.recipientName ?? '—')}, ${escHtml(order.recipientAddress1 ?? '')} ${escHtml(order.recipientCity ?? '')} ${escHtml(order.recipientProvince ?? '')} ${escHtml(order.recipientZip ?? '')} ${escHtml(order.recipientCountry ?? '')}<br/><b>Weight:</b> ${escHtml(order.packageBillingWeight ?? order.packageActualWeight ?? '—')} kg | <b>Print #:</b> ${reprintCount}</div><table><thead><tr><th>SKU</th><th>Product</th><th>Qty</th></tr></thead><tbody>${itemsHtml}</tbody></table></body></html>`;
    }

    const log = await this.prisma.printLog.create({
      data: {
        warehouseId: order.warehouseId,
        docType: dto.docType,
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        entityNo: order.orderNo,
        trackingNo: order.trackingNo,
        printerName: dto.printerName?.trim() || 'Default Printer',
        format: resolvedFormat,
        reprintCount,
        reason: dto.reason?.trim() || null,
        printedBy: actor?.sub ?? null,
      },
    });

    await this.opLog.log({
      entityType: 'PRINT_LOG',
      entityId: log.id,
      action: reprintCount > 1 ? 'REPRINT' : 'PRINT',
      afterData: {
        docType: dto.docType,
        entityNo: order.orderNo,
        reprintCount,
        reason: log.reason,
      },
      description: `${reprintCount > 1 ? `第 ${reprintCount} 次重打` : '打印'} ${dto.docType}（${order.orderNo}）`,
      operatorId: actor?.sub,
    });

    return {
      log,
      reprintCount,
      format: resolvedFormat,
      payload,
      entityNo: order.orderNo,
      trackingNo: order.trackingNo,
    };
  }

  async syncOrderLabel(orderId: string, dto: SyncOrderLabelDto, actor?: Actor) {
    const label = await this.carriers.generateLabel(
      orderId,
      { carrier: dto.carrier, forceRegenerate: dto.forceRegenerate ?? true },
      actor,
    );
    if (label.labelId) {
      return label;
    }

    const order = await this.prisma.outboundOrder.findUnique({
      where: { id: orderId },
      select: { warehouseId: true, orderNo: true },
    });
    if (!order) throw new NotFoundException('出库单不存在');

    const stored = await this.prisma.orderLabel.create({
      data: {
        outboundOrderId: orderId,
        warehouseId: order.warehouseId,
        source: 'CARRIER_API',
        format: label.labelFormat === 'ZPL' ? 'ZPL' : 'PDF',
        fileName: `${order.orderNo}-${label.trackingNo}.${label.labelFormat === 'ZPL' ? 'zpl' : 'html'}`,
        contentBase64: Buffer.from(label.labelPayload, 'utf8').toString('base64'),
        carrier: label.carrier,
        trackingNo: label.trackingNo,
        uploadedBy: actor?.sub ?? null,
      },
    });

    return { ...label, labelId: stored.id };
  }

  async getManifestScanForm(manifestId: string) {
    const manifest = await this.prisma.shipmentManifest.findUnique({
      where: { id: manifestId },
      include: { items: true, warehouse: true },
    });
    if (!manifest) throw new NotFoundException('交接总单不存在');
    assertWarehouseAccess(manifest.warehouseId);
    return this.renderScanForm(manifest);
  }

  private renderScanForm(manifest: {
    manifestNo: string;
    carrier: string;
    status: string;
    orderCount: number;
    boxCount: number;
    totalWeightKg: unknown;
    driverName: string | null;
    vehicleNo: string | null;
    warehouse: { code: string; name: string; address: string | null };
    items: Array<{ orderNo: string; trackingNo: string | null; boxCount: number; weightKg: unknown }>;
  }) {
    const rowsHtml = manifest.items
      .map(
        (it, i) =>
          `<tr><td>${i + 1}</td><td>${escHtml(it.orderNo)}</td><td>${escHtml(it.trackingNo ?? '—')}</td><td>${it.boxCount}</td><td>${escHtml(it.weightKg)} kg</td></tr>`,
      )
      .join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>SCAN FORM ${escHtml(manifest.manifestNo)}</title><style>body{font-family:sans-serif;padding:24px;color:#111}h1{margin:0 0 4px;font-size:20px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:12px}.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:14px 0;padding:12px;background:#f8fafc;border:1px solid #e2e8f0}</style></head><body><h1>CARRIER HANDOVER / SCAN FORM · ${escHtml(manifest.manifestNo)}</h1><div>Warehouse: ${escHtml(manifest.warehouse.code)} · ${escHtml(manifest.warehouse.name)} | Carrier: <b>${escHtml(manifest.carrier)}</b> | Status: ${escHtml(manifest.status)}</div><div class="summary"><div><b>Orders:</b> ${manifest.orderCount}</div><div><b>Boxes:</b> ${manifest.boxCount}</div><div><b>Total Weight:</b> ${escHtml(manifest.totalWeightKg)} kg</div><div><b>Driver/Vehicle:</b> ${escHtml(manifest.driverName ?? '—')} / ${escHtml(manifest.vehicleNo ?? '—')}</div></div><table><thead><tr><th>#</th><th>Order No</th><th>Tracking No</th><th>Boxes</th><th>Weight</th></tr></thead><tbody>${rowsHtml}</tbody></table></body></html>`;

    const zpl = [
      '^XA',
      `^FO40,30^A0N,36,36^FDSCAN FORM - ${manifest.carrier}^FS`,
      `^FO40,80^A0N,26,26^FDManifest: ${manifest.manifestNo} | Wh: ${manifest.warehouse.code}^FS`,
      `^FO40,120^A0N,26,26^FDOrders: ${manifest.orderCount} | Boxes: ${manifest.boxCount} | Wt: ${manifest.totalWeightKg}kg^FS`,
      `^FO40,170^BY2^BCN,90,Y,N,N^FD${manifest.manifestNo}^FS`,
      '^XZ',
    ].join('\n');

    return {
      manifestNo: manifest.manifestNo,
      carrier: manifest.carrier,
      orderCount: manifest.orderCount,
      boxCount: manifest.boxCount,
      totalWeightKg: Number(manifest.totalWeightKg),
      html,
      zpl,
    };
  }
}
