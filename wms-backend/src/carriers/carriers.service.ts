import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { assertWarehouseAccess } from '../common/warehouse-scope';
import { CarrierAdapter, SandboxCarrierAdapter } from './carrier-adapter';
import { GenerateLabelDto, ImportFuelActualsDto, TrackingWebhookDto } from './dto/carriers.dto';

/**
 * P2-03: Carrier Integration Service — pluggable label generation + tracking no
 * backfill, tracking event ingestion, and structured fuel-surcharge import.
 */
@Injectable()
export class CarriersService {
  private readonly adapter: CarrierAdapter = new SandboxCarrierAdapter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly integrations: IntegrationsService,
  ) {}

  async generateLabel(orderId: string, dto: GenerateLabelDto, actor?: { sub?: string }) {
    const order = await this.prisma.outboundOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('出库单不存在');
    assertWarehouseAccess(order.warehouseId);
    if (order.status === 'CANCELLED') {
      throw new BadRequestException('已取消的出库单不可生成面单');
    }
    if (order.trackingNo && !dto.forceRegenerate) {
      throw new BadRequestException(`出库单 ${order.orderNo} 已有跟踪号 ${order.trackingNo}，如需重打请传 forceRegenerate=true`);
    }

    const carrier = (dto.carrier ?? order.carrier ?? 'STANDARD').trim();
    const weightKg = Number(order.packageBillingWeight ?? order.packageActualWeight ?? order.totalWeightKg ?? 1);
    const label = await this.adapter.createLabel({
      orderNo: order.orderNo,
      carrier,
      recipientName: order.recipientName ?? 'RECIPIENT',
      recipientAddress: order.recipientAddress1 ?? '',
      recipientProvince: order.recipientProvince ?? '',
      recipientZip: order.recipientZip ?? '',
      recipientCountry: order.recipientCountry ?? 'CA',
      weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 1,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.outboundOrder.update({
        where: { id: orderId },
        data: { carrier: label.carrier, trackingNo: label.trackingNo },
      });
      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: orderId,
          action: 'GENERATE_LABEL',
          beforeData: { carrier: order.carrier, trackingNo: order.trackingNo },
          afterData: { carrier: label.carrier, trackingNo: label.trackingNo, adapter: label.adapter },
          description: `生成面单并回填跟踪号 ${label.trackingNo}（${label.carrier}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      await this.integrations.enqueueEvent(
        {
          eventType: 'ORDER_LABEL_GENERATED',
          entityType: 'OUTBOUND_ORDER',
          entityId: orderId,
          warehouseId: order.warehouseId,
          payload: { orderNo: order.orderNo, carrier: label.carrier, trackingNo: label.trackingNo },
        },
        tx,
      );
    });

    return { orderId, orderNo: order.orderNo, ...label };
  }

  async ingestTrackingEvent(dto: TrackingWebhookDto, actor?: { sub?: string }) {
    const order = await this.prisma.outboundOrder.findFirst({
      where: { trackingNo: dto.trackingNo.trim() },
    });
    if (!order) throw new NotFoundException(`未找到跟踪号为 ${dto.trackingNo} 的出库单`);
    assertWarehouseAccess(order.warehouseId);

    const traceText = `[${new Date().toISOString()}] ${dto.status}${dto.detail ? ` — ${dto.detail}` : ''}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.outboundOrder.update({
        where: { id: order.id },
        data: { trackingTrace: traceText },
      });
      await this.opLog.log(
        {
          entityType: 'OUTBOUND_ORDER',
          entityId: order.id,
          action: 'TRACKING_UPDATE',
          afterData: { trackingNo: dto.trackingNo, status: dto.status, detail: dto.detail },
          description: `承运商轨迹更新 ${order.orderNo}：${dto.status}`,
          operatorId: actor?.sub,
        },
        tx,
      );
    });

    return { orderId: order.id, orderNo: order.orderNo, trackingNo: order.trackingNo, trackingTrace: traceText };
  }

  /**
   * P2-03: Match carrier fuel surcharge bill rows against provisional CustomerBills.
   * Supports dryRun preview (default true for safety when omitted).
   */
  async importFuelActuals(dto: ImportFuelActualsDto, actor?: { sub?: string }) {
    const dryRun = dto.dryRun !== false;
    const results: Array<{ billNo: string; matched: boolean; billId?: string; fuelAmount: number; status: string }> = [];

    for (const row of dto.rows ?? []) {
      const bill = await this.prisma.customerBill.findUnique({
        where: { billNo: row.billNo.trim() },
        include: { items: true },
      });
      if (!bill) {
        results.push({ billNo: row.billNo, matched: false, fuelAmount: row.fuelAmount, status: 'NOT_FOUND' });
        continue;
      }
      const fuelItem = bill.items.find((it) => it.feeType === 'FUEL' && it.isProvisional);
      if (!bill.isProvisional || !fuelItem) {
        results.push({ billNo: row.billNo, matched: true, billId: bill.id, fuelAmount: row.fuelAmount, status: 'NOT_PROVISIONAL_FUEL' });
        continue;
      }
      results.push({ billNo: row.billNo, matched: true, billId: bill.id, fuelAmount: row.fuelAmount, status: dryRun ? 'READY_TO_FINALIZE' : 'STAGED_FOR_FINALIZE' });
      if (!dryRun) {
        await this.opLog.log({
          entityType: 'CUSTOMER_BILL',
          entityId: bill.id,
          action: 'FUEL_ACTUAL_IMPORTED',
          afterData: { billNo: bill.billNo, fuelAmount: row.fuelAmount },
          description: `导入承运商燃油实报金额 ${bill.billNo}：${row.fuelAmount}`,
          operatorId: actor?.sub,
        });
      }
    }

    return {
      dryRun,
      totalRows: results.length,
      matchedCount: results.filter((r) => r.status === 'READY_TO_FINALIZE' || r.status === 'STAGED_FOR_FINALIZE').length,
      results,
    };
  }
}
