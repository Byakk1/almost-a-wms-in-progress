import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, nextDocNo } from '../common/doc-no';
import { assertTransition, DOCK_APPOINTMENT_TRANSITIONS } from '../common/state-machine';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  resolveScopedWarehouseForWrite,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateDockAppointmentDto,
  TransitionDockAppointmentDto,
  UpdateDockAppointmentDto,
} from './dto/dock-appointment.dto';
import type { Actor } from '../users/users.service';

function parseUtcDate(dateStr: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    throw new BadRequestException('预约日期格式必须为 YYYY-MM-DD');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new BadRequestException(`无效日期：${dateStr}`);
  }
  return dt;
}

function monthRange(monthStr?: string): { month: string; start: Date; end: Date } {
  const now = new Date();
  const normalized =
    monthStr?.trim() ||
    `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const match = /^(\d{4})-(\d{2})$/.exec(normalized);
  if (!match) {
    throw new BadRequestException('月份参数格式必须为 YYYY-MM');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new BadRequestException(`无效月份：${normalized}`);
  }
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  return { month: normalized, start, end };
}

function formatDateIso(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

@Injectable()
export class DockAppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async list(
    query: {
      month?: string;
      kind?: string;
      status?: string;
      ownerUserId?: string;
      mine?: string;
      warehouseId?: string;
    },
    actor?: Actor,
  ) {
    const { month, start, end } = monthRange(query.month);
    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) {
      return { month, appointments: [], leads: [] };
    }

    const effectiveWarehouseId = scope ?? query.warehouseId?.trim() ?? undefined;

    const where: Record<string, unknown> = {
      appointmentDate: { gte: start, lt: end },
    };
    if (effectiveWarehouseId) where.warehouseId = effectiveWarehouseId;
    if (query.kind?.trim()) where.kind = query.kind.trim();
    if (query.status?.trim()) where.status = query.status.trim();
    if (query.mine === 'true' || query.mine === '1') {
      if (actor?.sub) where.ownerUserId = actor.sub;
    } else if (query.ownerUserId?.trim()) {
      where.ownerUserId = query.ownerUserId.trim();
    }

    const leadWhere: Record<string, unknown> = {
      isActive: true,
      role: { not: 'CUSTOMER' },
    };
    if (effectiveWarehouseId) {
      leadWhere.OR = [{ warehouseId: effectiveWarehouseId }, { warehouseId: null }];
    }

    const [rows, leads] = await Promise.all([
      this.prisma.dockAppointment.findMany({
        where,
        orderBy: [{ appointmentDate: 'asc' }, { timeSlot: 'asc' }, { createdAt: 'asc' }],
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          owner: { select: { id: true, name: true, role: true } },
        },
      }),
      this.prisma.user.findMany({
        where: leadWhere,
        select: { id: true, name: true, role: true, warehouseId: true },
        orderBy: { name: 'asc' },
        take: 100,
      }),
    ]);

    return {
      month,
      appointments: rows.map((row) => ({
        ...row,
        appointmentDate: formatDateIso(row.appointmentDate),
        ownerName: row.owner?.name ?? row.ownerName ?? null,
      })),
      leads,
    };
  }

  async create(dto: CreateDockAppointmentDto, actor?: Actor) {
    let warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);
    if (!warehouseId) {
      const firstActive = await this.prisma.warehouse.findFirst({
        where: { isActive: true },
        orderBy: { code: 'asc' },
        select: { id: true },
      });
      if (!firstActive) {
        throw new BadRequestException('暂无可用仓库，请先创建仓库');
      }
      warehouseId = firstActive.id;
    }

    const appointmentDate = parseUtcDate(dto.appointmentDate);

    let ownerUserId = dto.ownerUserId?.trim() || null;
    let ownerName = dto.ownerName?.trim() || null;
    if (ownerUserId) {
      const owner = await this.prisma.user.findUnique({
        where: { id: ownerUserId },
        select: { id: true, name: true, isActive: true },
      });
      if (!owner || !owner.isActive) {
        throw new BadRequestException('所选月台负责人不存在或已停用');
      }
      ownerName = owner.name;
    } else if (!ownerName && actor?.sub) {
      const self = await this.prisma.user.findUnique({
        where: { id: actor.sub },
        select: { id: true, name: true },
      });
      if (self) {
        ownerUserId = self.id;
        ownerName = self.name;
      }
    }

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('dock_appointment_no'))`;
      const prefix = dailyPrefix('DK');
      const last = await tx.dockAppointment.findFirst({
        where: { appointmentNo: { startsWith: prefix } },
        orderBy: { appointmentNo: 'desc' },
        select: { appointmentNo: true },
      });
      const appointmentNo = nextDocNo(prefix, last?.appointmentNo ?? null);

      const row = await tx.dockAppointment.create({
        data: {
          appointmentNo,
          warehouseId,
          title: dto.title.trim(),
          appointmentDate,
          timeSlot: dto.timeSlot?.trim() || '09:00-11:00',
          gate: dto.gate?.trim() || 'Dock A1',
          kind: dto.kind,
          status: 'SCHEDULED',
          ownerUserId,
          ownerName,
          refType: dto.refType?.trim() || null,
          refNo: dto.refNo?.trim() || null,
          remark: dto.remark?.trim() || null,
          createdBy: actor?.sub ?? null,
        },
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          owner: { select: { id: true, name: true, role: true } },
        },
      });

      await this.opLog.log(
        {
          entityType: 'DOCK_APPOINTMENT',
          entityId: row.id,
          action: 'CREATE',
          afterData: {
            appointmentNo: row.appointmentNo,
            appointmentDate: formatDateIso(row.appointmentDate),
            gate: row.gate,
            kind: row.kind,
          },
          description: `创建月台预约 ${row.appointmentNo}（${row.title}）`,
          operatorId: actor?.sub,
        },
        tx,
      );

      return row;
    });

    return {
      ...created,
      appointmentDate: formatDateIso(created.appointmentDate),
      ownerName: created.owner?.name ?? created.ownerName ?? null,
    };
  }

  async update(id: string, dto: UpdateDockAppointmentDto, actor?: Actor) {
    const existing = await this.prisma.dockAppointment.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('月台预约不存在');
    assertWarehouseAccess(existing.warehouseId);
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      throw new BadRequestException('已完工或已取消的月台预约不可编辑');
    }

    const data: Record<string, unknown> = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.appointmentDate !== undefined) {
      data.appointmentDate = parseUtcDate(dto.appointmentDate);
    }
    if (dto.timeSlot !== undefined) data.timeSlot = dto.timeSlot.trim() || '09:00-11:00';
    if (dto.gate !== undefined) data.gate = dto.gate.trim() || 'Dock A1';
    if (dto.kind !== undefined) data.kind = dto.kind;
    if (dto.refType !== undefined) data.refType = dto.refType?.trim() || null;
    if (dto.refNo !== undefined) data.refNo = dto.refNo?.trim() || null;
    if (dto.remark !== undefined) data.remark = dto.remark?.trim() || null;

    if (dto.ownerUserId !== undefined) {
      const uid = dto.ownerUserId.trim();
      if (!uid) {
        data.ownerUserId = null;
        data.ownerName = dto.ownerName?.trim() || null;
      } else {
        const owner = await this.prisma.user.findUnique({
          where: { id: uid },
          select: { id: true, name: true, isActive: true },
        });
        if (!owner || !owner.isActive) {
          throw new BadRequestException('所选月台负责人不存在或已停用');
        }
        data.ownerUserId = owner.id;
        data.ownerName = owner.name;
      }
    } else if (dto.ownerName !== undefined) {
      data.ownerName = dto.ownerName.trim() || null;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.dockAppointment.update({
        where: { id },
        data,
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          owner: { select: { id: true, name: true, role: true } },
        },
      });
      await this.opLog.log(
        {
          entityType: 'DOCK_APPOINTMENT',
          entityId: row.id,
          action: 'UPDATE',
          beforeData: {
            title: existing.title,
            appointmentDate: formatDateIso(existing.appointmentDate),
            gate: existing.gate,
          },
          afterData: {
            title: row.title,
            appointmentDate: formatDateIso(row.appointmentDate),
            gate: row.gate,
          },
          description: `更新月台预约 ${row.appointmentNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return row;
    });

    return {
      ...updated,
      appointmentDate: formatDateIso(updated.appointmentDate),
      ownerName: updated.owner?.name ?? updated.ownerName ?? null,
    };
  }

  async transitionStatus(id: string, dto: TransitionDockAppointmentDto, actor?: Actor) {
    const existing = await this.prisma.dockAppointment.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('月台预约不存在');
    assertWarehouseAccess(existing.warehouseId);

    if (
      dto.status === 'CANCELLED' &&
      actor?.role &&
      actor.role !== 'SUPER_ADMIN' &&
      actor.role !== 'WAREHOUSE_ADMIN'
    ) {
      throw new ForbiddenException('仅管理员可取消月台预约');
    }

    assertTransition(existing.status, dto.status, DOCK_APPOINTMENT_TRANSITIONS, '月台预约');

    const now = new Date();
    const data: Record<string, unknown> = { status: dto.status };
    if (dto.status === 'CHECKED_IN') data.checkedInAt = now;
    if (dto.status === 'COMPLETED') data.completedAt = now;
    if (dto.status === 'CANCELLED') data.cancelledAt = now;
    if (dto.remark !== undefined) data.remark = dto.remark.trim() || existing.remark;

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.dockAppointment.update({
        where: { id },
        data,
        include: {
          warehouse: { select: { id: true, code: true, name: true } },
          owner: { select: { id: true, name: true, role: true } },
        },
      });
      await this.opLog.log(
        {
          entityType: 'DOCK_APPOINTMENT',
          entityId: row.id,
          action: 'STATUS_CHANGE',
          beforeData: { status: existing.status },
          afterData: { status: row.status },
          description: `月台预约 ${row.appointmentNo} 状态变更：${existing.status} -> ${row.status}`,
          operatorId: actor?.sub,
        },
        tx,
      );
      return row;
    });

    return {
      ...updated,
      appointmentDate: formatDateIso(updated.appointmentDate),
      ownerName: updated.owner?.name ?? updated.ownerName ?? null,
    };
  }

  async remove(id: string, actor?: Actor) {
    const existing = await this.prisma.dockAppointment.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('月台预约不存在');
    assertWarehouseAccess(existing.warehouseId);
    if (existing.status !== 'SCHEDULED' && existing.status !== 'CANCELLED') {
      throw new BadRequestException('仅可删除“已预约”或“已取消”状态的月台预约');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.dockAppointment.delete({ where: { id } });
      await this.opLog.log(
        {
          entityType: 'DOCK_APPOINTMENT',
          entityId: id,
          action: 'DELETE',
          beforeData: { appointmentNo: existing.appointmentNo, status: existing.status },
          description: `删除月台预约 ${existing.appointmentNo}`,
          operatorId: actor?.sub,
        },
        tx,
      );
    });

    return { id, deleted: true };
  }
}
