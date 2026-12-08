import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ExceptionStatus } from '@prisma/client';
import { OperationLogService } from './operation-log.service';
import { dailyPrefix, nextDocNo } from './doc-no';
import { assertTransition, EXCEPTION_CASE_TRANSITIONS } from './state-machine';
import {
  scopedWarehouseId,
  assertWarehouseAccess,
  resolveScopedWarehouseForWrite,
} from './warehouse-scope';

/** The logged-in user, as far as a case needs to know them. */
type CaseActor = { email?: string };

// The audit rows written here name no operator: OperationLogService attributes
// them to the user of the current request. `createdBy` / `resolvedBy` are shown
// on the case itself, so they take that user's e-mail from the caller.
@Injectable()
export class ExceptionCaseService {
  constructor(
    private prisma: PrismaService,
    private opLog: OperationLogService,
  ) {}

  async create(dto: {
    entityType: string;
    entityId: string;
    entityNo?: string;
    type: string;
    severity?: string;
    title: string;
    description?: string;
    warehouseId?: string;
    customerId?: string;
    productId?: string;
    locationId?: string;
    attachments?: string[];
  }, actor?: CaseActor) {
    const warehouseId = resolveScopedWarehouseForWrite(dto.warehouseId);

    return this.prisma.$transaction(async (tx) => {
      // Share the same advisory lock key as PutawayTasksService so concurrent
      // exception case creations never race on EXC-YYMMDD-NNNN.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('exception_case_no'))`;
      const prefix = dailyPrefix('EXC');
      const latest = await tx.exceptionCase.findFirst({
        where: { caseNo: { startsWith: prefix } },
        orderBy: { caseNo: 'desc' },
        select: { caseNo: true },
      });
      const caseNo = nextDocNo(prefix, latest?.caseNo ?? null);

      const record = await tx.exceptionCase.create({
        data: {
          caseNo,
          entityType: dto.entityType,
          entityId: dto.entityId,
          entityNo: dto.entityNo,
          type: dto.type,
          severity: dto.severity || 'MEDIUM',
          title: dto.title,
          description: dto.description,
          warehouseId,
          customerId: dto.customerId,
          productId: dto.productId,
          locationId: dto.locationId,
          attachments: dto.attachments ? JSON.stringify(dto.attachments) : null,
          createdBy: actor?.email,
        },
      });

      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: record.id,
          action: 'CREATE',
          afterData: record,
          description: `创建异常工单 ${caseNo}，类型: ${dto.type}`,
        },
        tx,
      );

      return record;
    });
  }

  async list(params: {
    page?: number;
    pageSize?: number;
    status?: string;
    entityType?: string;
    warehouseId?: string;
    type?: string;
  }) {
    const page = params.page || 1;
    const pageSize = params.pageSize || 20;

    if (params.warehouseId) assertWarehouseAccess(params.warehouseId);
    const scope = scopedWarehouseId();
    const where: any = {};
    if (params.status) where.status = params.status;
    if (params.entityType) where.entityType = params.entityType;
    if (scope) {
      where.warehouseId = scope;
    } else if (params.warehouseId) {
      where.warehouseId = params.warehouseId;
    }
    if (params.type) where.type = params.type;

    const [data, total] = await Promise.all([
      this.prisma.exceptionCase.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.exceptionCase.count({ where }),
    ]);

    return { data, total, page, pageSize };
  }

  async detail(id: string) {
    const record = await this.prisma.exceptionCase.findUnique({ where: { id } });
    if (!record) throw new NotFoundException(`异常工单 ${id} 不存在`);
    assertWarehouseAccess(record.warehouseId);
    return record;
  }

  async startProcessing(id: string) {
    const record = await this.detail(id);
    assertTransition(record.status, ExceptionStatus.IN_PROGRESS, EXCEPTION_CASE_TRANSITIONS, '异常工单');

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.exceptionCase.updateMany({
        where: { id, status: ExceptionStatus.OPEN },
        data: { status: ExceptionStatus.IN_PROGRESS },
      });
      if (claimed.count === 0) {
        const latest = await tx.exceptionCase.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? record.status, ExceptionStatus.IN_PROGRESS, EXCEPTION_CASE_TRANSITIONS, '异常工单');
      }
      const updated = await tx.exceptionCase.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: id,
          action: 'START_PROCESSING',
          beforeData: { status: record.status },
          afterData: { status: updated.status },
          description: `开始处理异常工单 ${record.caseNo}`,
        },
        tx,
      );

      return updated;
    });
  }

  async resolve(id: string, dto: { resolution: string }, actor?: CaseActor) {
    const record = await this.detail(id);
    assertTransition(record.status, ExceptionStatus.RESOLVED, EXCEPTION_CASE_TRANSITIONS, '异常工单');

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.exceptionCase.updateMany({
        where: { id, status: { in: [ExceptionStatus.OPEN, ExceptionStatus.IN_PROGRESS] } },
        data: {
          status: ExceptionStatus.RESOLVED,
          resolution: dto.resolution,
          resolvedBy: actor?.email,
          resolvedAt: new Date(),
        },
      });
      if (claimed.count === 0) {
        const latest = await tx.exceptionCase.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? record.status, ExceptionStatus.RESOLVED, EXCEPTION_CASE_TRANSITIONS, '异常工单');
      }
      const updated = await tx.exceptionCase.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: id,
          action: 'RESOLVE',
          beforeData: { status: record.status },
          afterData: { status: updated.status, resolution: dto.resolution },
          description: `解决异常工单 ${record.caseNo}`,
        },
        tx,
      );

      return updated;
    });
  }

  async close(id: string) {
    const record = await this.detail(id);
    assertTransition(record.status, ExceptionStatus.CLOSED, EXCEPTION_CASE_TRANSITIONS, '异常工单');

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.exceptionCase.updateMany({
        where: { id, status: ExceptionStatus.RESOLVED },
        data: { status: ExceptionStatus.CLOSED },
      });
      if (claimed.count === 0) {
        const latest = await tx.exceptionCase.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? record.status, ExceptionStatus.CLOSED, EXCEPTION_CASE_TRANSITIONS, '异常工单');
      }
      const updated = await tx.exceptionCase.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: id,
          action: 'CLOSE',
          beforeData: { status: record.status },
          afterData: { status: updated.status },
          description: `关闭异常工单 ${record.caseNo}`,
        },
        tx,
      );

      return updated;
    });
  }

  async cancel(id: string) {
    const record = await this.detail(id);
    assertTransition(record.status, ExceptionStatus.CANCELLED, EXCEPTION_CASE_TRANSITIONS, '异常工单');

    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.exceptionCase.updateMany({
        where: { id, status: { in: [ExceptionStatus.OPEN, ExceptionStatus.IN_PROGRESS, ExceptionStatus.RESOLVED] } },
        data: { status: ExceptionStatus.CANCELLED },
      });
      if (claimed.count === 0) {
        const latest = await tx.exceptionCase.findUnique({ where: { id }, select: { status: true } });
        assertTransition(latest?.status ?? record.status, ExceptionStatus.CANCELLED, EXCEPTION_CASE_TRANSITIONS, '异常工单');
      }
      const updated = await tx.exceptionCase.findUniqueOrThrow({ where: { id } });

      await this.opLog.log(
        {
          entityType: 'EXCEPTION_CASE',
          entityId: id,
          action: 'CANCEL',
          beforeData: { status: record.status },
          afterData: { status: updated.status },
          description: `取消异常工单 ${record.caseNo}`,
        },
        tx,
      );

      return updated;
    });
  }

  /** Get all exceptions for a specific order/task */
  async findByEntity(entityType: string, entityId: string) {
    const scope = scopedWarehouseId();
    return this.prisma.exceptionCase.findMany({
      where: { entityType, entityId, ...(scope ? { warehouseId: scope } : {}) },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Dashboard stats: count by status */
  async stats(warehouseId?: string) {
    if (warehouseId) assertWarehouseAccess(warehouseId);
    const scope = scopedWarehouseId();
    const where: any = {};
    if (scope) where.warehouseId = scope;
    else if (warehouseId) where.warehouseId = warehouseId;

    const [open, inProgress, resolved, total] = await Promise.all([
      this.prisma.exceptionCase.count({ where: { ...where, status: 'OPEN' } }),
      this.prisma.exceptionCase.count({ where: { ...where, status: 'IN_PROGRESS' } }),
      this.prisma.exceptionCase.count({ where: { ...where, status: 'RESOLVED' } }),
      this.prisma.exceptionCase.count({ where }),
    ]);

    return { open, inProgress, resolved, total };
  }
}
