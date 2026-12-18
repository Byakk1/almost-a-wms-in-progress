import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { assertTransition, LPN_CONTAINER_TRANSITIONS } from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import { CreateLpnContainerDto, MoveLpnLocationDto } from './lpn-containers.dto';
import type { Actor } from '../users/users.service';

/** Amazon North America FBA standard pallet height cap: 72 inches = 182.9 cm. */
export const AMAZON_PALLET_MAX_HEIGHT_CM = 182.9;

const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

@Injectable()
export class LpnContainersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  private formatRow(row: any) {
    const heightCm = Number(row.heightCm ?? 0);
    const exceedsAmazonHeightLimit =
      row.containerType === 'PALLET' && heightCm > AMAZON_PALLET_MAX_HEIGHT_CM;
    const anchor = row.inboundDate ? new Date(row.inboundDate) : new Date(row.createdAt);
    const end = row.dispatchedAt ? new Date(row.dispatchedAt) : new Date();
    const ageDays = Math.max(1, Math.floor((end.getTime() - anchor.getTime()) / 86_400_000) + 1);
    return {
      ...row,
      lengthCm: Number(row.lengthCm),
      widthCm: Number(row.widthCm),
      heightCm,
      volumeCbm: Number(row.volumeCbm),
      grossWeightKg: Number(row.grossWeightKg),
      ageDays,
      exceedsAmazonHeightLimit,
    };
  }

  async list(query: {
    status?: string;
    containerType?: string;
    customerId?: string;
    q?: string;
    page?: number;
    pageSize?: number;
  }) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) {
      return { data: [], pagination: { page, pageSize, total: 0 } };
    }

    const where: Record<string, unknown> = {};
    if (wh) where.warehouseId = wh;
    if (query.status?.trim()) where.status = query.status.trim();
    if (query.containerType?.trim()) where.containerType = query.containerType.trim();
    if (query.customerId?.trim()) where.customerId = query.customerId.trim();
    if (query.q?.trim()) {
      const q = query.q.trim();
      where.OR = [
        { lpnCode: { contains: q, mode: 'insensitive' } },
        { remark: { contains: q, mode: 'insensitive' } },
        { customer: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.lpnContainer.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: 'desc' },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, name: true } },
          location: { select: { id: true, code: true, zone: true } },
        },
      }),
      this.prisma.lpnContainer.count({ where }),
    ]);

    return {
      data: rows.map((r) => this.formatRow(r)),
      pagination: { page, pageSize, total },
    };
  }

  async create(dto: CreateLpnContainerDto, actor?: Partial<Actor>) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId) ?? dto.warehouseId.trim();
    const containerType = dto.containerType ?? 'PALLET';
    const heightCm = Number(dto.heightCm);

    if (
      containerType === 'PALLET' &&
      heightCm > AMAZON_PALLET_MAX_HEIGHT_CM &&
      dto.enforceAmazonHeightLimit
    ) {
      throw new BadRequestException(
        `托盘高度 ${heightCm}cm 超过 Amazon 北美打托上限 ${AMAZON_PALLET_MAX_HEIGHT_CM}cm（72 英寸），请重新拆托或调整高度`,
      );
    }

    const [warehouse, customer] = await Promise.all([
      this.prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } }),
      this.prisma.customer.findUnique({ where: { id: dto.customerId }, select: { id: true } }),
    ]);
    if (!warehouse) throw new NotFoundException('仓库不存在');
    if (!customer) throw new NotFoundException('货主不存在');

    if (dto.locationId?.trim()) {
      const loc = await this.prisma.location.findUnique({
        where: { id: dto.locationId.trim() },
        select: { id: true, warehouseId: true },
      });
      if (!loc) throw new NotFoundException('目标板位/库位不存在');
      if (loc.warehouseId !== warehouseId) {
        throw new BadRequestException('所选库位不属于当前仓库');
      }
    }

    const volumeCbm = round4(
      (Number(dto.lengthCm) * Number(dto.widthCm) * heightCm) / 1_000_000,
    );
    const inboundDate = dto.inboundDate ? new Date(dto.inboundDate) : new Date();
    const codePrefix = containerType === 'PALLET' ? 'LPN-PAL' : 'LPN-CTN';

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const created = await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lpn_container_no'))`;
          const prefix = dailyPrefix(codePrefix);
          const last = await tx.lpnContainer.findFirst({
            where: { lpnCode: { startsWith: prefix } },
            orderBy: { lpnCode: 'desc' },
            select: { lpnCode: true },
          });
          const lpnCode = nextDocNo(prefix, last?.lpnCode ?? null);

          const row = await tx.lpnContainer.create({
            data: {
              lpnCode,
              containerType,
              warehouseId,
              customerId: dto.customerId,
              locationId: dto.locationId?.trim() || null,
              fbaTransferId: dto.fbaTransferId?.trim() || null,
              fbaOrderId: dto.fbaOrderId?.trim() || null,
              lengthCm: Number(dto.lengthCm),
              widthCm: Number(dto.widthCm),
              heightCm,
              volumeCbm,
              grossWeightKg: Number(dto.grossWeightKg),
              boxCount: dto.boxCount ?? 1,
              storageType: dto.storageType ?? 'FBA',
              status: 'IN_STORAGE',
              inboundDate,
              remark: dto.remark?.trim() || null,
            },
            include: {
              warehouse: { select: { id: true, code: true, name: true } },
              customer: { select: { id: true, code: true, name: true } },
              location: { select: { id: true, code: true, zone: true } },
            },
          });

          await this.opLog.log(
            {
              entityType: 'LPN_CONTAINER',
              entityId: row.id,
              action: 'CREATE',
              afterData: {
                lpnCode: row.lpnCode,
                containerType,
                volumeCbm,
                heightCm,
                boxCount: row.boxCount,
              },
              description: `登记 FBA 容器 ${row.lpnCode}（${containerType}，${volumeCbm} CBM，${row.boxCount} 箱）`,
              operatorId: actor?.sub,
            },
            tx,
          );
          return row;
        });

        const formatted = this.formatRow(created);
        return {
          ...formatted,
          amazonHeightWarning: formatted.exceedsAmazonHeightLimit
            ? `提示：托盘高度 ${heightCm}cm 超出 Amazon 北美 182.9cm（72寸）限高，发运 FBA 前需降高`
            : null,
        };
      } catch (err) {
        if (isUniqueViolation(err) && attempt < 4) continue;
        throw err;
      }
    }
    throw new ConflictException('生成 LPN 容器条码冲突，请重试');
  }

  async moveLocation(id: string, dto: MoveLpnLocationDto, actor?: Partial<Actor>) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.lpnContainer.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('LPN 容器不存在');
      assertWarehouseAccess(existing.warehouseId);
      if (existing.status === 'DISPATCHED') {
        throw new BadRequestException('已签出离仓的容器不可移库');
      }
      const loc = await tx.location.findUnique({
        where: { id: dto.locationId.trim() },
        select: { id: true, code: true, warehouseId: true },
      });
      if (!loc) throw new NotFoundException('目标库位不存在');
      if (loc.warehouseId !== existing.warehouseId) {
        throw new BadRequestException('目标库位不属于当前仓库');
      }

      const updated = await tx.lpnContainer.update({
        where: { id },
        data: { locationId: loc.id },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, name: true } },
          location: { select: { id: true, code: true, zone: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'LPN_CONTAINER',
          entityId: id,
          action: 'MOVE_LOCATION',
          beforeData: { locationId: existing.locationId },
          afterData: { locationId: loc.id, locationCode: loc.code },
          description: `LPN 容器 ${existing.lpnCode} 移至板位 ${loc.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return this.formatRow(updated);
    });
  }

  async transitionStatus(id: string, targetStatus: 'IN_STORAGE' | 'STAGED' | 'DISPATCHED', actor?: Partial<Actor>) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.lpnContainer.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('LPN 容器不存在');
      assertWarehouseAccess(existing.warehouseId);
      assertTransition(existing.status, targetStatus, LPN_CONTAINER_TRANSITIONS, 'LPN 容器');

      const claimed = await tx.lpnContainer.updateMany({
        where: { id, status: existing.status },
        data: {
          status: targetStatus,
          ...(targetStatus === 'DISPATCHED' ? { dispatchedAt: new Date() } : {}),
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException('LPN 容器状态已变更，请刷新页面');
      }

      const updated = await tx.lpnContainer.findUniqueOrThrow({
        where: { id },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          customer: { select: { id: true, code: true, name: true } },
          location: { select: { id: true, code: true, zone: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'LPN_CONTAINER',
          entityId: id,
          action: targetStatus,
          beforeData: { status: existing.status },
          afterData: { status: targetStatus },
          description: `LPN 容器 ${existing.lpnCode} 状态变更：${existing.status} -> ${targetStatus}`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return this.formatRow(updated);
    });
  }
}
