import { Injectable, NotFoundException, BadRequestException, ConflictException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import { assertWarehouseAccess, resolveScopedWarehouseForWrite, scopedWarehouseId } from '../common/warehouse-scope';
import type { LocationStatus } from '@prisma/client';

interface ListLocationsQuery {
  floor?: number;
  status?: LocationStatus;
  warehouseId?: string;
}

@Injectable()
export class LocationsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly opLog?: OperationLogService,
  ) {}

  async list(query: ListLocationsQuery) {
    const wh = scopedWarehouseId();
    const where: any = {};
    if (query.floor !== undefined) where.floor = Number(query.floor);
    if (query.status) where.status = query.status;
    if (wh) where.warehouseId = wh;
    else if (query.warehouseId) where.warehouseId = query.warehouseId;

    return this.prisma.location.findMany({
      where,
      include: { locationTypeConfig: true },
      orderBy: [{ pickSeq: 'asc' }, { zone: 'asc' }, { row: 'asc' }, { col: 'asc' }],
    });
  }

  async create(body: {
    code: string;
    warehouseId: string;
    zone?: string;
    row: string;
    col: number;
    floor?: number;
    pickSeq?: number;
    status?: LocationStatus;
    locationType?: 'PICK' | 'STORAGE';
    locationTypeConfigId?: string | null;
    minQty?: number;
    maxQty?: number;
    dedicatedCustomerId?: string | null;
    dedicatedProductId?: string | null;
  }) {
    const warehouseId = resolveScopedWarehouseForWrite(body.warehouseId);
    if (!warehouseId) {
      throw new BadRequestException('warehouseId is required');
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.location.create({
          data: {
            code: body.code,
            warehouseId,
            zone: body.zone,
            row: body.row,
            col: Number(body.col),
            floor: body.floor !== undefined ? Number(body.floor) : undefined,
            pickSeq: body.pickSeq !== undefined ? Number(body.pickSeq) : undefined,
            status: body.status ?? 'EMPTY',
            locationType: body.locationType ?? 'STORAGE',
            locationTypeConfigId: body.locationTypeConfigId || null,
            minQty: body.minQty !== undefined ? Number(body.minQty) : 0,
            maxQty: body.maxQty !== undefined ? Number(body.maxQty) : 0,
            dedicatedCustomerId: body.dedicatedCustomerId || null,
            dedicatedProductId: body.dedicatedProductId || null,
          },
        });
        await this.opLog?.log(
          {
            entityType: 'LOCATION',
            entityId: created.id,
            action: 'CREATE',
            afterData: {
              code: created.code,
              warehouseId: created.warehouseId,
              zone: created.zone,
              row: created.row,
              col: created.col,
              floor: created.floor,
              pickSeq: created.pickSeq,
              status: created.status,
            },
            description: `新建库位 ${created.code}`,
          },
          tx,
        );
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`当前仓库下已存在相同库位编码：${body.code}`);
      }
      throw err;
    }
  }

  async update(
    id: string,
    body: Partial<{
      code: string;
      zone: string;
      row: string;
      col: number;
      floor: number;
      pickSeq: number;
      status: LocationStatus;
      locationType: 'PICK' | 'STORAGE';
      minQty: number;
      maxQty: number;
      dedicatedCustomerId: string | null;
      dedicatedProductId: string | null;
    }>,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const existing = await tx.location.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('库位不存在');
        assertWarehouseAccess(existing.warehouseId);
        const updated = await tx.location.update({ where: { id }, data: body });
        await this.opLog?.log(
          {
            entityType: 'LOCATION',
            entityId: id,
            action: 'UPDATE',
            beforeData: {
              code: existing.code,
              zone: existing.zone,
              row: existing.row,
              col: existing.col,
              floor: existing.floor,
              pickSeq: existing.pickSeq,
              status: existing.status,
            },
            afterData: {
              code: updated.code,
              zone: updated.zone,
              row: updated.row,
              col: updated.col,
              floor: updated.floor,
              pickSeq: updated.pickSeq,
              status: updated.status,
            },
            description: `更新库位 ${updated.code}`,
          },
          tx,
        );
        return updated;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`当前仓库下已存在相同库位编码：${body.code ?? ''}`);
      }
      throw err;
    }
  }

  async remove(id: string) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.location.findUnique({ where: { id } });
      if (!existing) throw new NotFoundException('库位不存在');
      assertWarehouseAccess(existing.warehouseId);
      await tx.location.delete({ where: { id } });
      await this.opLog?.log(
        {
          entityType: 'LOCATION',
          entityId: id,
          action: 'DELETE',
          beforeData: {
            code: existing.code,
            warehouseId: existing.warehouseId,
            status: existing.status,
          },
          description: `删除库位 ${existing.code}`,
        },
        tx,
      );
      return true;
    });
  }
}
