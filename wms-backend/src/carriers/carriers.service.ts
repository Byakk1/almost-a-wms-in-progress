import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { BillsService } from '../bills/bills.service';
import { assertWarehouseAccess, NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { CarrierAdapter, SandboxCarrierAdapter } from './carrier-adapter';
import { GenerateLabelDto, ImportFuelActualsDto, TrackingWebhookDto } from './dto/carriers.dto';
import type { ConfirmationCode } from '../bills/dto/bill.dto';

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
    private readonly billsService: BillsService,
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
   * P2-03 + Phase 0: Match carrier pass-through fuel surcharge rows against provisional
   * CustomerBills. Supports dryRun preview (default true), staged logging, or live
   * finalization via BillsService.finalize() when `dryRun=false` & `applyFinalize=true`.
   */
  async importFuelActuals(dto: ImportFuelActualsDto, actor?: { sub?: string }) {
    const dryRun = dto.dryRun !== false;
    const applyFinalize = !dryRun && dto.applyFinalize === true;
    const surchargeCode = (dto.surchargeCode?.trim() || 'FUEL').toUpperCase();
    const confirmations: ConfirmationCode[] = dto.confirmations ?? [];

    const surchargeDef = await this.prisma.surcharge.findUnique({
      where: { code: surchargeCode },
      select: { code: true, calcType: true },
    });
    if (surchargeDef && surchargeDef.calcType !== 'PASS_THROUGH') {
      throw new BadRequestException(
        `附加费 ${surchargeCode} 的计算方式为 ${surchargeDef.calcType}，仅 PASS_THROUGH（实报实销）支持实报导入`,
      );
    }

    const results: Array<{
      billNo: string;
      matched: boolean;
      billId?: string;
      surchargeCode: string;
      fuelAmount: number;
      status: string;
      finalizedAmount?: number;
      pendingCodes?: string[];
      pendingConfirmations?: ConfirmationCode[];
      blockers?: string[];
      error?: string;
    }> = [];

    for (const row of dto.rows ?? []) {
      const billNo = row.billNo.trim();
      const bill = await this.prisma.customerBill.findUnique({
        where: { billNo },
        include: { items: true },
      });
      if (!bill) {
        results.push({
          billNo,
          matched: false,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'NOT_FOUND',
        });
        continue;
      }

      const fuelItem = bill.items.find(
        (it) =>
          it.feeType === surchargeCode &&
          it.isProvisional &&
          (it.kind === 'SURCHARGE' || it.kind === null),
      );
      if (!bill.isProvisional || !fuelItem) {
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'NOT_PROVISIONAL_FUEL',
        });
        continue;
      }

      const actuals = [{ code: surchargeCode, amount: row.fuelAmount }];

      if (dryRun) {
        const preview = await this.billsService.previewFinalize(bill.id, actuals, confirmations);
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: preview.isProvisional ? 'STILL_PROVISIONAL' : 'READY_TO_FINALIZE',
          pendingCodes: preview.pendingCodes,
          pendingConfirmations: preview.pendingConfirmations,
          blockers: preview.blockers,
        });
        continue;
      }

      if (!applyFinalize) {
        await this.opLog.log({
          entityType: 'CUSTOMER_BILL',
          entityId: bill.id,
          action: 'FUEL_ACTUAL_IMPORTED',
          afterData: { billNo: bill.billNo, surchargeCode, fuelAmount: row.fuelAmount },
          description: `导入承运商实报金额 ${bill.billNo}（${surchargeCode}）：${row.fuelAmount}`,
          operatorId: actor?.sub,
        });
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'STAGED_FOR_FINALIZE',
        });
        continue;
      }

      try {
        const preview = await this.billsService.previewFinalize(bill.id, actuals, confirmations);
        if (preview.isProvisional) {
          results.push({
            billNo,
            matched: true,
            billId: bill.id,
            surchargeCode,
            fuelAmount: row.fuelAmount,
            status: 'STILL_PROVISIONAL',
            pendingCodes: preview.pendingCodes,
            pendingConfirmations: preview.pendingConfirmations,
            blockers: preview.blockers,
          });
          continue;
        }

        const finalized = await this.billsService.finalize(bill.id, actuals, confirmations);
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'FINALIZED',
          finalizedAmount: Number(finalized.amount),
        });
      } catch (err) {
        results.push({
          billNo,
          matched: true,
          billId: bill.id,
          surchargeCode,
          fuelAmount: row.fuelAmount,
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      dryRun,
      applyFinalize,
      surchargeCode,
      totalRows: results.length,
      matchedCount: results.filter((r) =>
        ['READY_TO_FINALIZE', 'STAGED_FOR_FINALIZE', 'FINALIZED', 'STILL_PROVISIONAL'].includes(
          r.status,
        ),
      ).length,
      finalizedCount: results.filter((r) => r.status === 'FINALIZED').length,
      stillProvisionalCount: results.filter((r) => r.status === 'STILL_PROVISIONAL').length,
      results,
    };
  }

  /**
   * Phase 1: Scan shipped orders whose carrier trackingTrace indicates an exception
   * and idempotently create POST_SHIP OutboundException records.
   */
  async syncCarrierIssues(actor?: { sub?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) {
      return { scannedCount: 0, createdCount: 0, createdOrderNos: [] as string[] };
    }

    const candidates = await this.prisma.outboundOrder.findMany({
      where: {
        status: 'SHIPPED',
        trackingTrace: { not: null },
        ...(scope ? { warehouseId: scope } : {}),
      },
      include: {
        exceptions: { where: { status: 'OPEN' }, select: { id: true } },
      },
      take: 300,
    });

    const issuePattern = /\b(EXCEPTION|UNDELIVERABLE|LOST|DAMAGED|HELD|RETURN_TO_SENDER)\b/i;
    const createdOrderNos: string[] = [];

    for (const order of candidates) {
      if (!order.trackingTrace || !issuePattern.test(order.trackingTrace)) continue;
      if (order.exceptions.length > 0) continue;

      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('outbound_exception_no'))`;
        const prefix = dailyPrefix('EX');
        const last = await tx.outboundException.findFirst({
          where: { exceptionNo: { startsWith: prefix } },
          orderBy: { exceptionNo: 'desc' },
          select: { exceptionNo: true },
        });
        const exceptionNo = nextDocNo(prefix, last?.exceptionNo ?? null);

        await tx.outboundException.create({
          data: {
            exceptionNo,
            outboundOrderId: order.id,
            type: 'OTHER',
            stage: 'POST_SHIP',
            reason: `承运商轨迹异常同步：${order.trackingTrace}`,
            status: 'OPEN',
          },
        });

        await this.opLog.log(
          {
            entityType: 'OUTBOUND_ORDER',
            entityId: order.id,
            action: 'CARRIER_ISSUE_SYNC',
            afterData: { exceptionNo, trackingTrace: order.trackingTrace },
            description: `同步服务商问题件 ${order.orderNo} -> ${exceptionNo}`,
            operatorId: actor?.sub,
          },
          tx,
        );
      });
      createdOrderNos.push(order.orderNo);
    }

    return {
      scannedCount: candidates.length,
      createdCount: createdOrderNos.length,
      createdOrderNos,
    };
  }
}
