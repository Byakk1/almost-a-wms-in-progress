import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { isUniqueViolation } from '../common/doc-no';
import { NO_WAREHOUSE_SENTINEL, scopedWarehouseId } from '../common/warehouse-scope';
import {
  CreateWarehouseDto,
  ToggleWarehouseStatusDto,
  UpdateWarehouseDto,
} from './dto/warehouse.dto';
import type { Actor } from '../users/users.service';

@Injectable()
export class WarehousesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(includeInactive = false) {
    const wh = scopedWarehouseId();
    if (wh === NO_WAREHOUSE_SENTINEL) return [];
    const rows = await this.prisma.warehouse.findMany({
      where: {
        ...(includeInactive ? {} : { isActive: true }),
        ...(wh ? { id: wh } : {}),
      },
      orderBy: { code: 'asc' },
    });
    return rows.map((w) => ({
      id: w.id,
      code: w.code,
      name: w.name,
      address: w.address ?? null,
      pickupAddress: w.pickupAddress ?? null,
      timezone: w.timezone,
      unitSystem: (w as any).unitSystem ?? 'METRIC',
      hourlyLaborRate: Number((w as any).hourlyLaborRate ?? 22),
      isActive: w.isActive,
      createdAt: w.createdAt,
    }));
  }

  async create(dto: CreateWarehouseDto, actor?: Actor) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const address = dto.address?.trim() || null;
    const pickupAddress = dto.pickupAddress?.trim() || null;
    const timezone = dto.timezone?.trim() || 'UTC';
    const unitSystem = dto.unitSystem === 'IMPERIAL' ? 'IMPERIAL' : 'METRIC';
    const hourlyLaborRate =
      dto.hourlyLaborRate !== undefined && Number.isFinite(Number(dto.hourlyLaborRate))
        ? Number(dto.hourlyLaborRate)
        : 22;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.warehouse.create({
          data: { code, name, address, pickupAddress, timezone, unitSystem, hourlyLaborRate, isActive: true },
        });
        await this.opLog.log(
          {
            entityType: 'WAREHOUSE',
            entityId: created.id,
            action: 'CREATE',
            afterData: { code: created.code, name: created.name, timezone: created.timezone, hourlyLaborRate },
            description: `新建仓库 ${created.code}（${created.name}）`,
            operatorId: actor?.sub,
          },
          tx,
        );
        return {
          id: created.id,
          code: created.code,
          name: created.name,
          address: created.address ?? null,
          pickupAddress: created.pickupAddress ?? null,
          timezone: created.timezone,
          unitSystem: (created as any).unitSystem ?? 'METRIC',
          hourlyLaborRate: Number((created as any).hourlyLaborRate ?? 22),
          isActive: created.isActive,
          createdAt: created.createdAt,
        };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`仓库编码 ${code} 已存在`);
      }
      throw err;
    }
  }

  async update(id: string, dto: UpdateWarehouseDto, actor?: Actor) {
    const existing = await this.prisma.warehouse.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('仓库不存在');

    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.address !== undefined) data.address = dto.address.trim() || null;
    if (dto.pickupAddress !== undefined) data.pickupAddress = dto.pickupAddress.trim() || null;
    if (dto.timezone !== undefined) data.timezone = dto.timezone.trim() || 'UTC';
    if (dto.unitSystem !== undefined) data.unitSystem = dto.unitSystem;
    if (dto.hourlyLaborRate !== undefined) data.hourlyLaborRate = Number(dto.hourlyLaborRate);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.warehouse.update({ where: { id }, data });
      await this.opLog.log(
        {
          entityType: 'WAREHOUSE',
          entityId: updated.id,
          action: 'UPDATE',
          beforeData: {
            name: existing.name,
            address: existing.address,
            timezone: existing.timezone,
            unitSystem: existing.unitSystem,
            hourlyLaborRate: Number((existing as any).hourlyLaborRate ?? 22),
          },
          afterData: {
            name: updated.name,
            address: updated.address,
            timezone: updated.timezone,
            unitSystem: updated.unitSystem,
            hourlyLaborRate: Number((updated as any).hourlyLaborRate ?? 22),
          },
          description: `更新仓库 ${updated.code}（${updated.name}）`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return {
        id: updated.id,
        code: updated.code,
        name: updated.name,
        address: updated.address ?? null,
        pickupAddress: updated.pickupAddress ?? null,
        timezone: updated.timezone,
        unitSystem: updated.unitSystem,
        hourlyLaborRate: Number((updated as any).hourlyLaborRate ?? 22),
        isActive: updated.isActive,
        createdAt: updated.createdAt,
      };
    });
  }

  async setStatus(id: string, dto: ToggleWarehouseStatusDto, actor?: Actor) {
    const existing = await this.prisma.warehouse.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('仓库不存在');

    if (!dto.isActive && existing.isActive) {
      const activeCount = await this.prisma.warehouse.count({ where: { isActive: true } });
      if (activeCount <= 1) {
        throw new BadRequestException('至少需要保留一个启用的仓库，不可停用最后一个活跃仓库');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.warehouse.update({
        where: { id },
        data: { isActive: dto.isActive },
      });
      await this.opLog.log(
        {
          entityType: 'WAREHOUSE',
          entityId: updated.id,
          action: 'STATUS_CHANGE',
          beforeData: { isActive: existing.isActive },
          afterData: { isActive: updated.isActive },
          description: `${updated.isActive ? '启用' : '停用'}仓库 ${updated.code}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return {
        id: updated.id,
        code: updated.code,
        name: updated.name,
        address: updated.address ?? null,
        pickupAddress: updated.pickupAddress ?? null,
        timezone: updated.timezone,
        unitSystem: updated.unitSystem,
        hourlyLaborRate: Number((updated as any).hourlyLaborRate ?? 22),
        isActive: updated.isActive,
        createdAt: updated.createdAt,
      };
    });
  }
}
