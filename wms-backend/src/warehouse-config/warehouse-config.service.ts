import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
  ConsumePackagingDto,
  CreateLocationTypeDto,
  CreatePackagingMaterialDto,
  CreatePickCartDto,
  CreateWarehouseZoneDto,
  RestockPackagingDto,
  UpdateLocationTypeDto,
  UpdatePackagingMaterialDto,
  UpdatePickCartDto,
  UpdateWarehouseZoneDto,
} from './dto/warehouse-config.dto';
import type { Actor } from '../users/users.service';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

@Injectable()
export class WarehouseConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  private async resolveWarehouseId(inputWarehouseId?: string): Promise<string> {
    const resolved = resolveScopedWarehouseForWrite(inputWarehouseId);
    if (resolved) return resolved;
    const first = await this.prisma.warehouse.findFirst({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (!first) throw new BadRequestException('请指定所属仓库');
    return first.id;
  }

  // ─── Zones ──────────────────────────────────────────────────────────

  async listZones(warehouseId?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const targetWh = scope ?? warehouseId;
    return this.prisma.warehouseZone.findMany({
      where: targetWh ? { warehouseId: targetWh } : {},
      include: { warehouse: { select: { code: true, name: true } } },
      orderBy: [{ warehouseId: 'asc' }, { code: 'asc' }],
    });
  }

  async createZone(dto: CreateWarehouseZoneDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    try {
      const row = await this.prisma.warehouseZone.create({
        data: {
          warehouseId,
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          zoneType: dto.zoneType ?? 'STORAGE',
          temperatureType: dto.temperatureType ?? 'AMBIENT',
          remark: dto.remark?.trim() || null,
        },
      });
      await this.opLog.log({
        entityType: 'WAREHOUSE_ZONE',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, name: row.name, zoneType: row.zoneType },
        description: `创建仓库分区 ${row.code} (${row.name})`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`分区编码「${dto.code}」已存在`);
      throw e;
    }
  }

  async updateZone(id: string, dto: UpdateWarehouseZoneDto, actor?: Actor) {
    const existing = await this.prisma.warehouseZone.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('仓库分区不存在');
    assertWarehouseAccess(existing.warehouseId);
    const row = await this.prisma.warehouseZone.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.zoneType !== undefined ? { zoneType: dto.zoneType } : {}),
        ...(dto.temperatureType !== undefined ? { temperatureType: dto.temperatureType } : {}),
        ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'WAREHOUSE_ZONE',
      entityId: id,
      action: 'UPDATE',
      afterData: { name: row.name, zoneType: row.zoneType, isActive: row.isActive },
      description: `更新仓库分区 ${row.code}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  async deleteZone(id: string) {
    const existing = await this.prisma.warehouseZone.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('仓库分区不存在');
    assertWarehouseAccess(existing.warehouseId);
    await this.prisma.warehouseZone.delete({ where: { id } });
    return { id, deleted: true };
  }

  // ─── Location Types ─────────────────────────────────────────────────

  async listLocationTypes(warehouseId?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const targetWh = scope ?? warehouseId;
    return this.prisma.locationTypeConfig.findMany({
      where: targetWh ? { warehouseId: targetWh } : {},
      include: { warehouse: { select: { code: true, name: true } } },
      orderBy: [{ warehouseId: 'asc' }, { code: 'asc' }],
    });
  }

  async createLocationType(dto: CreateLocationTypeDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    const autoVol =
      dto.maxVolumeCbm ??
      (dto.lengthCm && dto.widthCm && dto.heightCm
        ? Number(((dto.lengthCm * dto.widthCm * dto.heightCm) / 1_000_000).toFixed(4))
        : null);
    try {
      const row = await this.prisma.locationTypeConfig.create({
        data: {
          warehouseId,
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          lengthCm: dto.lengthCm ?? null,
          widthCm: dto.widthCm ?? null,
          heightCm: dto.heightCm ?? null,
          maxWeightKg: dto.maxWeightKg ?? null,
          maxVolumeCbm: autoVol,
          allowMixedSku: dto.allowMixedSku ?? true,
        },
      });
      await this.opLog.log({
        entityType: 'LOCATION_TYPE',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, name: row.name },
        description: `创建库位类型 ${row.code} (${row.name})`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`库位类型「${dto.code}」已存在`);
      throw e;
    }
  }

  async updateLocationType(id: string, dto: UpdateLocationTypeDto, actor?: Actor) {
    const existing = await this.prisma.locationTypeConfig.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('库位类型不存在');
    assertWarehouseAccess(existing.warehouseId);
    const row = await this.prisma.locationTypeConfig.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.lengthCm !== undefined ? { lengthCm: dto.lengthCm } : {}),
        ...(dto.widthCm !== undefined ? { widthCm: dto.widthCm } : {}),
        ...(dto.heightCm !== undefined ? { heightCm: dto.heightCm } : {}),
        ...(dto.maxWeightKg !== undefined ? { maxWeightKg: dto.maxWeightKg } : {}),
        ...(dto.maxVolumeCbm !== undefined ? { maxVolumeCbm: dto.maxVolumeCbm } : {}),
        ...(dto.allowMixedSku !== undefined ? { allowMixedSku: dto.allowMixedSku } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'LOCATION_TYPE',
      entityId: id,
      action: 'UPDATE',
      afterData: { name: row.name, isActive: row.isActive },
      description: `更新库位类型 ${row.code}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  // ─── Packaging Materials & Consumptions ─────────────────────────────

  async listPackagingMaterials(warehouseId?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const targetWh = scope ?? warehouseId;
    return this.prisma.packagingMaterial.findMany({
      where: targetWh ? { warehouseId: targetWh } : {},
      include: { warehouse: { select: { code: true, name: true } } },
      orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
    });
  }

  async createPackagingMaterial(dto: CreatePackagingMaterialDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    try {
      const row = await this.prisma.packagingMaterial.create({
        data: {
          warehouseId,
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          category: dto.category ?? 'CARTON',
          lengthCm: dto.lengthCm ?? null,
          widthCm: dto.widthCm ?? null,
          heightCm: dto.heightCm ?? null,
          innerLengthCm: dto.innerLengthCm ?? null,
          innerWidthCm: dto.innerWidthCm ?? null,
          innerHeightCm: dto.innerHeightCm ?? null,
          maxWeightKg: dto.maxWeightKg ?? null,
          tareWeightKg: dto.tareWeightKg ?? null,
          unitPrice: dto.unitPrice ?? 0,
          currency: (dto.currency ?? 'CAD').toUpperCase(),
          stockQty: dto.stockQty ?? 0,
          safetyStock: dto.safetyStock ?? 0,
        },
      });
      await this.opLog.log({
        entityType: 'PACKAGING_MATERIAL',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, unitPrice: Number(row.unitPrice), stockQty: row.stockQty },
        description: `新建包材 ${row.code} (${row.name})`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`包材编码「${dto.code}」已存在`);
      throw e;
    }
  }

  async updatePackagingMaterial(id: string, dto: UpdatePackagingMaterialDto, actor?: Actor) {
    const existing = await this.prisma.packagingMaterial.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('包材不存在');
    assertWarehouseAccess(existing.warehouseId);
    const row = await this.prisma.packagingMaterial.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.lengthCm !== undefined ? { lengthCm: dto.lengthCm } : {}),
        ...(dto.widthCm !== undefined ? { widthCm: dto.widthCm } : {}),
        ...(dto.heightCm !== undefined ? { heightCm: dto.heightCm } : {}),
        ...(dto.innerLengthCm !== undefined ? { innerLengthCm: dto.innerLengthCm } : {}),
        ...(dto.innerWidthCm !== undefined ? { innerWidthCm: dto.innerWidthCm } : {}),
        ...(dto.innerHeightCm !== undefined ? { innerHeightCm: dto.innerHeightCm } : {}),
        ...(dto.maxWeightKg !== undefined ? { maxWeightKg: dto.maxWeightKg } : {}),
        ...(dto.tareWeightKg !== undefined ? { tareWeightKg: dto.tareWeightKg } : {}),
        ...(dto.unitPrice !== undefined ? { unitPrice: dto.unitPrice } : {}),
        ...(dto.currency !== undefined ? { currency: dto.currency.toUpperCase() } : {}),
        ...(dto.safetyStock !== undefined ? { safetyStock: dto.safetyStock } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'PACKAGING_MATERIAL',
      entityId: id,
      action: 'UPDATE',
      afterData: { name: row.name, unitPrice: Number(row.unitPrice), isActive: row.isActive },
      description: `更新包材 ${row.code}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  async restockPackaging(id: string, dto: RestockPackagingDto, actor?: Actor) {
    const existing = await this.prisma.packagingMaterial.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('包材不存在');
    assertWarehouseAccess(existing.warehouseId);
    const row = await this.prisma.packagingMaterial.update({
      where: { id },
      data: { stockQty: { increment: dto.qty } },
    });
    await this.opLog.log({
      entityType: 'PACKAGING_MATERIAL',
      entityId: id,
      action: 'RESTOCK',
      beforeData: { stockQty: existing.stockQty },
      afterData: { stockQty: row.stockQty, added: dto.qty },
      description: `包材 ${row.code} 补货 +${dto.qty}${dto.remark ? `（${dto.remark}）` : ''}`,
      operatorId: actor?.sub,
    });
    return row;
  }

  /**
   * Atomically deducts packaging stock and records a billable PackagingConsumption row.
   * Reusable both from standalone API and inside OutboundOrdersService.completePacking tx.
   */
  async consumePackagingInTx(
    tx: Prisma.TransactionClient,
    dto: ConsumePackagingDto,
    actorId?: string,
  ) {
    const mat = await tx.packagingMaterial.findUnique({ where: { id: dto.materialId } });
    if (!mat) throw new NotFoundException('包材不存在');
    assertWarehouseAccess(mat.warehouseId);
    if (!mat.isActive) throw new BadRequestException(`包材 ${mat.code} 已停用`);

    const deducted = await tx.packagingMaterial.updateMany({
      where: { id: mat.id, stockQty: { gte: dto.qty } },
      data: { stockQty: { decrement: dto.qty } },
    });
    if (deducted.count === 0) {
      throw new BadRequestException(`包材 ${mat.code} 库存不足（当前库存 ${mat.stockQty}，需求 ${dto.qty}）`);
    }

    const unitPrice = Number(mat.unitPrice);
    const totalAmount = round2(unitPrice * dto.qty);
    const row = await tx.packagingConsumption.create({
      data: {
        warehouseId: mat.warehouseId,
        customerId: dto.customerId,
        materialId: mat.id,
        outboundOrderId: dto.outboundOrderId ?? null,
        orderNo: dto.orderNo ?? null,
        qty: dto.qty,
        unitPriceSnapshot: unitPrice,
        currency: mat.currency,
        totalAmount,
        billable: dto.billable ?? true,
        remark: dto.remark?.trim() || null,
        consumedBy: actorId ?? null,
      },
      include: {
        material: { select: { code: true, name: true } },
        customer: { select: { code: true, name: true } },
      },
    });

    await this.opLog.log(
      {
        entityType: 'PACKAGING_CONSUMPTION',
        entityId: row.id,
        action: 'CONSUME',
        afterData: {
          materialCode: mat.code,
          qty: dto.qty,
          totalAmount,
          orderNo: dto.orderNo ?? null,
          billable: row.billable,
        },
        description: `扣减包材 ${mat.code} × ${dto.qty}（${totalAmount} ${mat.currency}）`,
        operatorId: actorId,
      },
      tx,
    );
    return row;
  }

  async consumePackaging(dto: ConsumePackagingDto, actor?: Actor) {
    return this.prisma.$transaction((tx) => this.consumePackagingInTx(tx, dto, actor?.sub));
  }

  async listPackagingConsumptions(query: { customerId?: string; orderNo?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    return this.prisma.packagingConsumption.findMany({
      where: {
        ...(scope ? { warehouseId: scope } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        ...(query.orderNo?.trim()
          ? { orderNo: { contains: query.orderNo.trim(), mode: 'insensitive' } }
          : {}),
      },
      include: {
        material: { select: { code: true, name: true, category: true } },
        customer: { select: { code: true, name: true } },
        warehouse: { select: { code: true } },
      },
      orderBy: { consumedAt: 'desc' },
      take: 200,
    });
  }

  // ─── Pick Carts ─────────────────────────────────────────────────────

  async listPickCarts(warehouseId?: string) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const targetWh = scope ?? warehouseId;
    return this.prisma.pickCart.findMany({
      where: targetWh ? { warehouseId: targetWh } : {},
      include: { warehouse: { select: { code: true, name: true } } },
      orderBy: [{ warehouseId: 'asc' }, { code: 'asc' }],
    });
  }

  async createPickCart(dto: CreatePickCartDto, actor?: Actor) {
    const warehouseId = await this.resolveWarehouseId(dto.warehouseId);
    try {
      const row = await this.prisma.pickCart.create({
        data: {
          warehouseId,
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          slotCount: dto.slotCount ?? 12,
          remark: dto.remark?.trim() || null,
        },
      });
      await this.opLog.log({
        entityType: 'PICK_CART',
        entityId: row.id,
        action: 'CREATE',
        afterData: { code: row.code, slotCount: row.slotCount },
        description: `新建拣货车 ${row.code} (${row.slotCount} 格口)`,
        operatorId: actor?.sub,
      });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`拣货车编号「${dto.code}」已存在`);
      throw e;
    }
  }

  async updatePickCart(id: string, dto: UpdatePickCartDto, actor?: Actor) {
    const existing = await this.prisma.pickCart.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('拣货车不存在');
    assertWarehouseAccess(existing.warehouseId);
    const row = await this.prisma.pickCart.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.slotCount !== undefined ? { slotCount: dto.slotCount } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.currentWaveId !== undefined ? { currentWaveId: dto.currentWaveId } : {}),
        ...(dto.remark !== undefined ? { remark: dto.remark?.trim() || null } : {}),
      },
    });
    await this.opLog.log({
      entityType: 'PICK_CART',
      entityId: id,
      action: 'UPDATE',
      afterData: { status: row.status, currentWaveId: row.currentWaveId },
      description: `更新拣货车 ${row.code} 状态为 ${row.status}`,
      operatorId: actor?.sub,
    });
    return row;
  }
}
