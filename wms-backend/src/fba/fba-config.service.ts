import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateFbaChargeDto,
  CreateFbaProductDto,
  UpdateFbaProductDto,
  UpsertFbaFeeRuleDto,
  UpsertFcAddressDto,
} from './dto/fba.dto';
import type { Actor } from '../users/users.service';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class FbaConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  // ─── FC Addresses ───────────────────────────────────────────────────

  async listFcAddresses(includeInactive = false) {
    return this.prisma.fbaFcAddress.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ countryCode: 'asc' }, { fcCode: 'asc' }],
    });
  }

  async upsertFcAddress(dto: UpsertFcAddressDto, actor?: Actor) {
    const fcCode = dto.fcCode.trim().toUpperCase();
    const row = await this.prisma.fbaFcAddress.upsert({
      where: { fcCode },
      create: {
        fcCode,
        countryCode: dto.countryCode.trim().toUpperCase(),
        provinceState: dto.provinceState.trim(),
        city: dto.city.trim(),
        postalCode: dto.postalCode.trim().toUpperCase(),
        addressLine1: dto.addressLine1.trim(),
        region: dto.region?.trim().toUpperCase() || null,
        isActive: dto.isActive ?? true,
      },
      update: {
        countryCode: dto.countryCode.trim().toUpperCase(),
        provinceState: dto.provinceState.trim(),
        city: dto.city.trim(),
        postalCode: dto.postalCode.trim().toUpperCase(),
        addressLine1: dto.addressLine1.trim(),
        region: dto.region?.trim().toUpperCase() || null,
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_FC_ADDRESS',
      entityId: row.id,
      action: 'UPSERT',
      afterData: { fcCode: row.fcCode, countryCode: row.countryCode, city: row.city },
      description: `维护 FBA FC 仓地址 ${row.fcCode} (${row.countryCode})`,
      operatorId: actor?.sub,
    });
    return row;
  }

  async deleteFcAddress(id: string) {
    const existing = await this.prisma.fbaFcAddress.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('FBA 地址不存在');
    await this.prisma.fbaFcAddress.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ─── FBA Logistics Products ─────────────────────────────────────────

  async listProducts(includeInactive = false) {
    return this.prisma.fbaLogisticsProduct.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
    });
  }

  async createProduct(dto: CreateFbaProductDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    try {
      const row = await this.prisma.fbaLogisticsProduct.create({
        data: {
          code,
          name: dto.name.trim(),
          transportMode: dto.transportMode ?? 'TRUCK',
          countryScope: dto.countryScope?.trim().toUpperCase() || null,
          carrierName: dto.carrierName?.trim() || null,
          estimatedDays: dto.estimatedDays ?? null,
          maxBoxWeightKg: dto.maxBoxWeightKg ?? null,
          remark: dto.remark?.trim() || null,
        },
      });
      await this.opLog.log({
        entityType: 'FBA_LOGISTICS_PRODUCT',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, transportMode: row.transportMode },
        description: `新建 FBA 物流产品 ${row.code} (${row.name})`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`FBA 物流产品编码「${code}」已存在`);
      throw e;
    }
  }

  async updateProduct(id: string, dto: UpdateFbaProductDto, actor?: Actor) {
    const existing = await this.prisma.fbaLogisticsProduct.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('FBA 物流产品不存在');
    const row = await this.prisma.fbaLogisticsProduct.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.transportMode !== undefined ? { transportMode: dto.transportMode } : {}),
        ...(dto.countryScope !== undefined ? { countryScope: dto.countryScope?.trim().toUpperCase() || null } : {}),
        ...(dto.carrierName !== undefined ? { carrierName: dto.carrierName?.trim() || null } : {}),
        ...(dto.estimatedDays !== undefined ? { estimatedDays: dto.estimatedDays } : {}),
        ...(dto.maxBoxWeightKg !== undefined ? { maxBoxWeightKg: dto.maxBoxWeightKg } : {}),
        ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_LOGISTICS_PRODUCT',
      entityId: id,
      action: 'UPDATE',
      afterData: { code: row.code, isActive: row.isActive },
      description: `更新 FBA 物流产品 ${row.code}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  // ─── FBA Fee Rules & Manual Charges ─────────────────────────────────

  async listFeeRules(includeInactive = false) {
    return this.prisma.fbaFeeRule.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ feeCategory: 'asc' }, { code: 'asc' }],
    });
  }

  async upsertFeeRule(dto: UpsertFbaFeeRuleDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    const row = await this.prisma.fbaFeeRule.upsert({
      where: { code },
      create: {
        code,
        name: dto.name.trim(),
        feeCategory: dto.feeCategory ?? 'OTHER',
        unitType: dto.unitType ?? 'PER_UNIT',
        unitPrice: dto.unitPrice,
        currency: (dto.currency ?? 'CAD').toUpperCase(),
        remark: dto.remark?.trim() || null,
        isActive: dto.isActive ?? true,
      },
      update: {
        name: dto.name.trim(),
        ...(dto.feeCategory !== undefined ? { feeCategory: dto.feeCategory } : {}),
        ...(dto.unitType !== undefined ? { unitType: dto.unitType } : {}),
        unitPrice: dto.unitPrice,
        ...(dto.currency !== undefined ? { currency: dto.currency.toUpperCase() } : {}),
        remark: dto.remark?.trim() || null,
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'FBA_FEE_RULE',
      entityId: row.id,
      action: 'UPSERT',
      afterData: { code: row.code, unitPrice: Number(row.unitPrice), currency: row.currency },
      description: `维护 FBA 费用规则 ${row.code} (${row.unitPrice} ${row.currency})`,
      operatorId: actor?.sub,
    });
    return row;
  }

  async listCharges(query: { customerId?: string; fbaOrderId?: string; fbaTransferId?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.fbaChargeRecord.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(query.fbaOrderId ? { fbaOrderId: query.fbaOrderId } : {}),
        ...(query.fbaTransferId ? { fbaTransferId: query.fbaTransferId } : {}),
      },
      include: {
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true } },
      },
      orderBy: { chargedAt: 'desc' },
      take: 200,
    });
  }

  async createCharge(dto: CreateFbaChargeDto, actor?: Actor) {
    let warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    let refNo = dto.refNo?.trim() || '';

    if (dto.fbaOrderId) {
      const ord = await this.prisma.fbaOrder.findUnique({ where: { id: dto.fbaOrderId } });
      if (!ord) throw new NotFoundException('关联的 FBA 订单不存在');
      assertWarehouseAccess(ord.warehouseId);
      if (ord.customerId !== dto.customerId) {
        throw new BadRequestException('关联的 FBA 订单不属于所选客户');
      }
      warehouseId = ord.warehouseId;
      refNo = refNo || ord.orderNo;
    } else if (dto.fbaTransferId) {
      const tr = await this.prisma.fbaTransfer.findUnique({ where: { id: dto.fbaTransferId } });
      if (!tr) throw new NotFoundException('关联的 FBA 转运单不存在');
      assertWarehouseAccess(tr.warehouseId);
      if (tr.customerId !== dto.customerId) {
        throw new BadRequestException('关联的 FBA 转运单不属于所选客户');
      }
      warehouseId = tr.warehouseId;
      refNo = refNo || tr.transferNo;
    }

    if (!warehouseId) {
      const first = await this.prisma.warehouse.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (!first) throw new BadRequestException('请指定所属仓库');
      warehouseId = first.id;
    }

    let feeName = dto.feeName?.trim() || '';
    let unitPrice = dto.unitPrice;
    let currency = dto.currency?.trim().toUpperCase() || '';

    if (dto.feeRuleCode?.trim()) {
      const rule = await this.prisma.fbaFeeRule.findUnique({
        where: { code: dto.feeRuleCode.trim().toUpperCase() },
      });
      if (!rule) throw new NotFoundException(`FBA 费用规则「${dto.feeRuleCode}」不存在`);
      feeName = feeName || rule.name;
      if (unitPrice === undefined) unitPrice = Number(rule.unitPrice);
      currency = currency || rule.currency;
    }

    if (!feeName) throw new BadRequestException('请指定费用名称或选择 FBA 费用规则');
    if (unitPrice === undefined || !Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new BadRequestException('请填写有效的费用单价');
    }
    currency = currency || 'CAD';
    const totalAmount = round2(unitPrice * dto.qty);

    const row = await this.prisma.fbaChargeRecord.create({
      data: {
        warehouseId,
        customerId: dto.customerId,
        fbaOrderId: dto.fbaOrderId ?? null,
        fbaTransferId: dto.fbaTransferId ?? null,
        refNo: refNo || 'FBA-MANUAL',
        feeRuleCode: dto.feeRuleCode?.trim().toUpperCase() || null,
        feeName,
        qty: dto.qty,
        unitPriceSnapshot: unitPrice,
        currency,
        totalAmount,
        billable: dto.billable ?? true,
        remark: dto.remark?.trim() || null,
        chargedBy: actor?.sub ?? null,
      },
      include: { customer: { select: { code: true, name: true } } },
    });

    await this.opLog.log({
      entityType: dto.fbaOrderId ? 'FBA_ORDER' : dto.fbaTransferId ? 'FBA_TRANSFER' : 'FBA_CHARGE',
      entityId: dto.fbaOrderId ?? dto.fbaTransferId ?? row.id,
      action: 'FBA_CHARGE',
      afterData: { feeName: row.feeName, qty: row.qty, totalAmount, currency, billable: row.billable },
      description: `登记 FBA 收费「${row.feeName}」×${row.qty} = ${totalAmount} ${currency}`,
      operatorId: actor?.sub,
    });
    return row;
  }
}
