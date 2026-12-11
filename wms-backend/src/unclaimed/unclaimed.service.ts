import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, UNCLAIMED_PARCEL_TRANSITIONS } from '../common/state-machine';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  ClaimUnclaimedDto,
  ConvertUnclaimedDto,
  CreateUnclaimedParcelDto,
  DisposeUnclaimedDto,
  PortalClaimRequestDto,
} from './dto/unclaimed.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class UnclaimedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(query: { status?: string; q?: string }) {
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];
    const where: Record<string, unknown> = {};
    if (scope) where.warehouseId = scope;
    if (query.status) where.status = query.status;
    const q = query.q?.trim();
    if (q) {
      where.OR = [
        { parcelNo: { contains: q, mode: 'insensitive' } },
        { trackingNo: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ];
    }
    return this.prisma.unclaimedParcel.findMany({
      where,
      include: {
        warehouse: { select: { code: true, name: true } },
        claimedCustomer: { select: { code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async create(dto: CreateUnclaimedParcelDto, actor?: Actor) {
    let warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      const first = await this.prisma.warehouse.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (!first) throw new BadRequestException('请先配置有效仓库');
      warehouseId = first.id;
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('unclaimed_parcel_no'))`;
      const prefix = dailyPrefix('UC');
      const last = await tx.unclaimedParcel.findFirst({
        where: { parcelNo: { startsWith: prefix } },
        orderBy: { parcelNo: 'desc' },
        select: { parcelNo: true },
      });
      const parcelNo = nextDocNo(prefix, last?.parcelNo ?? null);

      const created = await tx.unclaimedParcel.create({
        data: {
          parcelNo,
          warehouseId,
          trackingNo: dto.trackingNo.trim(),
          carrier: dto.carrier?.trim() || null,
          weightKg: dto.weightKg ?? null,
          tempLocationCode: dto.tempLocationCode?.trim() || null,
          description: dto.description?.trim() || null,
          photoUrlsJson: dto.photoUrls?.length ? JSON.stringify(dto.photoUrls) : null,
          status: 'UNCLAIMED',
          receivedBy: actor?.sub ?? null,
        },
        include: {
          warehouse: { select: { code: true, name: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'UNCLAIMED_PARCEL',
          entityId: created.id,
          action: 'CREATE',
          afterData: { parcelNo: created.parcelNo, trackingNo: created.trackingNo },
          description: `登记无主包裹 ${created.parcelNo}（运单 ${created.trackingNo}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return created;
    });
  }

  /**
   * Customer Portal privacy-safe exact tracking lookup:
   * NEVER lists arbitrary parcels from other customers; requires an exact trackingNo match
   * and returns only UNCLAIMED parcels or parcels already claimed by THIS customer.
   */
  async portalLookupByTracking(trackingNo: string, customerId: string) {
    const cleaned = trackingNo?.trim();
    if (!cleaned || cleaned.length < 4) {
      throw new BadRequestException('请输入完整的快递运单号进行精确查询');
    }
    const rows = await this.prisma.unclaimedParcel.findMany({
      where: {
        trackingNo: { equals: cleaned, mode: 'insensitive' },
        OR: [{ status: 'UNCLAIMED' }, { claimedCustomerId: customerId }],
      },
      select: {
        id: true,
        parcelNo: true,
        trackingNo: true,
        carrier: true,
        weightKg: true,
        description: true,
        status: true,
        claimNote: true,
        claimedAt: true,
        convertedDocType: true,
        convertedDocNo: true,
        createdAt: true,
        warehouse: { select: { code: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return rows;
  }

  async portalListMyClaims(customerId: string) {
    return this.prisma.unclaimedParcel.findMany({
      where: { claimedCustomerId: customerId },
      select: {
        id: true,
        parcelNo: true,
        trackingNo: true,
        carrier: true,
        weightKg: true,
        description: true,
        status: true,
        claimNote: true,
        claimedAt: true,
        convertedDocType: true,
        convertedDocNo: true,
        createdAt: true,
        warehouse: { select: { code: true, name: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
  }

  async portalRequestClaim(id: string, customerId: string, dto: PortalClaimRequestDto, actor?: Actor) {
    const parcel = await this.prisma.unclaimedParcel.findUnique({ where: { id } });
    if (!parcel) throw new NotFoundException('无主包裹不存在');
    if (parcel.claimedCustomerId && parcel.claimedCustomerId !== customerId) {
      throw new ForbiddenException('该包裹已由其他客户认领');
    }
    assertTransition(parcel.status, 'CLAIM_REQUESTED', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');

    const updated = await this.prisma.unclaimedParcel.update({
      where: { id },
      data: {
        status: 'CLAIM_REQUESTED',
        claimedCustomerId: customerId,
        claimNote: dto.claimNote?.trim() || null,
        claimedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'UNCLAIMED_PARCEL',
      entityId: id,
      action: 'PORTAL_CLAIM_REQUEST',
      beforeData: { status: parcel.status },
      afterData: { status: updated.status, claimedCustomerId: customerId },
      description: `客户门户申请认领无主包裹 ${parcel.parcelNo}`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async confirmClaim(id: string, dto: ClaimUnclaimedDto, actor?: Actor) {
    const parcel = await this.prisma.unclaimedParcel.findUnique({ where: { id } });
    if (!parcel) throw new NotFoundException('无主包裹不存在');
    assertWarehouseAccess(parcel.warehouseId);
    assertTransition(parcel.status, 'CLAIMED', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');

    const cust = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!cust) throw new NotFoundException('客户不存在');

    const updated = await this.prisma.unclaimedParcel.update({
      where: { id },
      data: {
        status: 'CLAIMED',
        claimedCustomerId: cust.id,
        claimNote: dto.claimNote?.trim() || parcel.claimNote,
        claimedAt: parcel.claimedAt ?? new Date(),
      },
      include: { claimedCustomer: { select: { code: true, name: true } } },
    });

    await this.opLog.log({
      entityType: 'UNCLAIMED_PARCEL',
      entityId: id,
      action: 'CLAIM_CONFIRM',
      beforeData: { status: parcel.status },
      afterData: { status: 'CLAIMED', customerId: cust.id, customerCode: cust.code },
      description: `确认无主包裹 ${parcel.parcelNo} 归属客户 ${cust.code}`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async rejectClaim(id: string, actor?: Actor) {
    const parcel = await this.prisma.unclaimedParcel.findUnique({ where: { id } });
    if (!parcel) throw new NotFoundException('无主包裹不存在');
    assertWarehouseAccess(parcel.warehouseId);
    assertTransition(parcel.status, 'UNCLAIMED', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');

    const updated = await this.prisma.unclaimedParcel.update({
      where: { id },
      data: {
        status: 'UNCLAIMED',
        claimedCustomerId: null,
        claimNote: null,
        claimedAt: null,
      },
    });
    await this.opLog.log({
      entityType: 'UNCLAIMED_PARCEL',
      entityId: id,
      action: 'CLAIM_REJECT',
      beforeData: { status: parcel.status, claimedCustomerId: parcel.claimedCustomerId },
      afterData: { status: 'UNCLAIMED' },
      description: `驳回无主包裹 ${parcel.parcelNo} 认领申请并退回待认领池`,
      operatorId: actor?.sub,
    });
    return updated;
  }

  async convertToReceiving(id: string, dto: ConvertUnclaimedDto, actor?: Actor) {
    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException('转入库单至少需要指定 1 个 SKU 明细');
    }
    return this.prisma.$transaction(async (tx) => {
      const parcel = await tx.unclaimedParcel.findUnique({ where: { id } });
      if (!parcel) throw new NotFoundException('无主包裹不存在');
      assertWarehouseAccess(parcel.warehouseId);
      assertTransition(parcel.status, 'CONVERTED_RECEIVING', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');
      if (!parcel.claimedCustomerId) {
        throw new BadRequestException('请先确认包裹归属客户后再转单');
      }

      const productIds = [...new Set(dto.items.map((i) => i.productId))];
      const products = await tx.product.findMany({
        where: { id: { in: productIds }, customerId: parcel.claimedCustomerId },
        select: { id: true },
      });
      if (products.length !== productIds.length) {
        throw new BadRequestException('部分商品不存在或不属于已认领客户');
      }

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('receiving_order_no'))`;
      const prefix = dailyPrefix('IN');
      const last = await tx.receivingOrder.findFirst({
        where: { receivingNo: { startsWith: prefix } },
        orderBy: { receivingNo: 'desc' },
        select: { receivingNo: true },
      });
      const receivingNo = nextDocNo(prefix, last?.receivingNo ?? null);
      const expectedQuantity = dto.items.reduce((s, i) => s + i.qty, 0);

      const receiving = await tx.receivingOrder.create({
        data: {
          receivingNo,
          customerId: parcel.claimedCustomerId,
          warehouseId: parcel.warehouseId,
          trackingNo: parcel.trackingNo,
          expectedQuantity,
          status: 'ARRIVED',
          arrivedAt: new Date(),
          remark: dto.remark?.trim() || `由无主包裹 ${parcel.parcelNo} 认领转化`,
          items: {
            create: dto.items.map((i) => ({ productId: i.productId, expectedQty: i.qty })),
          },
        },
      });

      const updated = await tx.unclaimedParcel.update({
        where: { id },
        data: {
          status: 'CONVERTED_RECEIVING',
          convertedDocType: 'RECEIVING_ORDER',
          convertedDocId: receiving.id,
          convertedDocNo: receiving.receivingNo,
          resolvedAt: new Date(),
        },
      });

      await this.opLog.log(
        {
          entityType: 'UNCLAIMED_PARCEL',
          entityId: id,
          action: 'CONVERT_RECEIVING',
          afterData: { receivingNo: receiving.receivingNo, receivingId: receiving.id },
          description: `无主包裹 ${parcel.parcelNo} 转化为入库单 ${receiving.receivingNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { parcel: updated, receivingOrder: receiving };
    });
  }

  async convertToReturn(id: string, dto: ConvertUnclaimedDto, actor?: Actor) {
    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException('转退件单至少需要指定 1 个 SKU 明细');
    }
    return this.prisma.$transaction(async (tx) => {
      const parcel = await tx.unclaimedParcel.findUnique({ where: { id } });
      if (!parcel) throw new NotFoundException('无主包裹不存在');
      assertWarehouseAccess(parcel.warehouseId);
      assertTransition(parcel.status, 'CONVERTED_RETURN', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');
      if (!parcel.claimedCustomerId) {
        throw new BadRequestException('请先确认包裹归属客户后再转单');
      }

      const productIds = [...new Set(dto.items.map((i) => i.productId))];
      const products = await tx.product.findMany({
        where: { id: { in: productIds }, customerId: parcel.claimedCustomerId },
        select: { id: true },
      });
      if (products.length !== productIds.length) {
        throw new BadRequestException('部分商品不存在或不属于已认领客户');
      }

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('return_order_no'))`;
      const prefix = dailyPrefix('RMA');
      const last = await tx.returnOrder.findFirst({
        where: { returnNo: { startsWith: prefix } },
        orderBy: { returnNo: 'desc' },
        select: { returnNo: true },
      });
      const returnNo = nextDocNo(prefix, last?.returnNo ?? null);
      const expectedQty = dto.items.reduce((s, i) => s + i.qty, 0);

      const ret = await tx.returnOrder.create({
        data: {
          returnNo,
          warehouseId: parcel.warehouseId,
          customerId: parcel.claimedCustomerId,
          carrier: parcel.carrier,
          trackingNo: parcel.trackingNo,
          status: 'RECEIVED',
          expectedQty,
          receivedQty: expectedQty,
          totalWeightKg: parcel.weightKg,
          receivedAt: new Date(),
          reason: dto.remark?.trim() || `无主退件认领转化（${parcel.parcelNo}）`,
          createdBy: actor?.sub ?? null,
          items: {
            create: dto.items.map((i) => ({
              productId: i.productId,
              expectedQty: i.qty,
              receivedQty: i.qty,
            })),
          },
        },
      });

      const updated = await tx.unclaimedParcel.update({
        where: { id },
        data: {
          status: 'CONVERTED_RETURN',
          convertedDocType: 'RETURN_ORDER',
          convertedDocId: ret.id,
          convertedDocNo: ret.returnNo,
          resolvedAt: new Date(),
        },
      });

      await this.opLog.log(
        {
          entityType: 'UNCLAIMED_PARCEL',
          entityId: id,
          action: 'CONVERT_RETURN',
          afterData: { returnNo: ret.returnNo, returnId: ret.id },
          description: `无主包裹 ${parcel.parcelNo} 转化为退件单 ${ret.returnNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return { parcel: updated, returnOrder: ret };
    });
  }

  async dispose(id: string, dto: DisposeUnclaimedDto, actor?: Actor) {
    const parcel = await this.prisma.unclaimedParcel.findUnique({ where: { id } });
    if (!parcel) throw new NotFoundException('无主包裹不存在');
    assertWarehouseAccess(parcel.warehouseId);
    assertTransition(parcel.status, 'DISPOSED', UNCLAIMED_PARCEL_TRANSITIONS, '无主包裹');

    const updated = await this.prisma.unclaimedParcel.update({
      where: { id },
      data: {
        status: 'DISPOSED',
        claimNote: dto.reason?.trim() || parcel.claimNote,
        resolvedAt: new Date(),
      },
    });
    await this.opLog.log({
      entityType: 'UNCLAIMED_PARCEL',
      entityId: id,
      action: 'DISPOSE',
      beforeData: { status: parcel.status },
      afterData: { status: 'DISPOSED', reason: dto.reason },
      description: `无主包裹 ${parcel.parcelNo} 已标记销毁处置`,
      operatorId: actor?.sub,
    });
    return updated;
  }
}
