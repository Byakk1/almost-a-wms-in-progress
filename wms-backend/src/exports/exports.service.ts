import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type * as fs from 'node:fs';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { dailyPrefix, isUniqueViolation, nextDocNo } from '../common/doc-no';
import {
  assertWarehouseAccess,
  NO_WAREHOUSE_SENTINEL,
  scopedWarehouseId,
} from '../common/warehouse-scope';
import {
  CreateExportJobDto,
  CreateExportTemplateDto,
  CreateOrderExportJobDto,
  UpdateExportTemplateDto,
} from './dto/export.dto';
import { LocalDiskExportStorage } from './export-storage.service';
import { ExportWorkerService } from './export-worker.service';
import {
  extensionForFormat,
  MIME_TYPE_BY_FORMAT,
  parseExportResultPayload,
  parseExportResultSummary,
  resolveExportTimezone,
  type ExportFileFormat,
  type ExportJobPayload,
  type ExportVisibility,
  type ResolvedExportContext,
} from './export.types';
import {
  ALLOWED_ORDER_EXPORT_FIELDS,
  ORDER_EXPORT_FIELDS,
  type ExportColumnDef,
} from './handlers/outbound-order.handler';
import { escapeCsvCell } from './spreadsheet.util';
import type { Actor } from '../users/users.service';

export { escapeCsvCell, ORDER_EXPORT_FIELDS, type ExportColumnDef };

export const EXPORT_RATE_LIMIT_WINDOW_MS = 60_000;
export const EXPORT_RATE_LIMIT_MAX_REQUESTS = 5;
export const EXPORT_MAX_CONCURRENT_JOBS = 3;

const ELEVATED_STAFF_DOWNLOAD_ROLES = new Set(['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE']);

const JOB_LIST_SELECT = {
  id: true,
  jobNo: true,
  jobCategory: true,
  visibility: true,
  warehouseId: true,
  customerId: true,
  entityType: true,
  fileFormat: true,
  templateId: true,
  fileName: true,
  status: true,
  totalMatched: true,
  rowCount: true,
  fileSizeBytes: true,
  resultJson: true,
  errorMessage: true,
  createdBy: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  expiresAt: true,
} as const;

function mapJobForList<T extends { resultJson?: string | null }>(row: T) {
  const { resultJson, ...rest } = row;
  return {
    ...rest,
    resultSummary: parseExportResultSummary(resultJson),
  };
}

export interface JobDownloadStreamResult {
  fileName: string;
  mimeType: string;
  fileSizeBytes?: number | null;
  stream?: fs.ReadStream;
  legacyCsvContent?: string;
}

@Injectable()
export class ExportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
    private readonly worker: ExportWorkerService,
    private readonly storage: LocalDiskExportStorage,
  ) {}

  listAvailableFields() {
    return ORDER_EXPORT_FIELDS;
  }

  async listTemplates() {
    const rows = await this.prisma.orderExportTemplate.findMany({
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    });
    return rows.map((r) => ({
      ...r,
      columns: JSON.parse(r.columnsJson) as ExportColumnDef[],
    }));
  }

  private validateColumns(columns: ExportColumnDef[]) {
    if (!columns || columns.length === 0) {
      throw new BadRequestException('导出模板至少需要包含一个字段列');
    }
    for (const c of columns) {
      if (!ALLOWED_ORDER_EXPORT_FIELDS.has(c.field)) {
        throw new BadRequestException(`不支持的导出字段：${c.field}`);
      }
    }
  }

  async createTemplate(dto: CreateExportTemplateDto, actor?: Actor) {
    this.validateColumns(dto.columns);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (dto.isDefault) {
          await tx.orderExportTemplate.updateMany({
            where: { isDefault: true },
            data: { isDefault: false },
          });
        }
        const created = await tx.orderExportTemplate.create({
          data: {
            name: dto.name.trim(),
            entityType: 'OUTBOUND_ORDER',
            columnsJson: JSON.stringify(dto.columns),
            isDefault: Boolean(dto.isDefault),
            createdBy: actor?.sub ?? null,
          },
        });
        return { ...created, columns: dto.columns };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`导出模板「${dto.name.trim()}」已存在`);
      }
      throw err;
    }
  }

  async updateTemplate(id: string, dto: UpdateExportTemplateDto) {
    const existing = await this.prisma.orderExportTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('导出模板不存在');
    if (dto.columns) this.validateColumns(dto.columns);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isDefault) {
        await tx.orderExportTemplate.updateMany({
          where: { isDefault: true, id: { not: id } },
          data: { isDefault: false },
        });
      }
      const updated = await tx.orderExportTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.columns !== undefined ? { columnsJson: JSON.stringify(dto.columns) } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
        },
      });
      return { ...updated, columns: JSON.parse(updated.columnsJson) as ExportColumnDef[] };
    });
  }

  async deleteTemplate(id: string) {
    const existing = await this.prisma.orderExportTemplate.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('导出模板不存在');
    await this.prisma.orderExportTemplate.delete({ where: { id } });
    return { id, deleted: true };
  }

  private async resolveLiveCustomerId(actorId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { customerId: true },
    });
    if (!user?.customerId) {
      throw new ForbiddenException('当前客户账号尚未绑定货主档案，无权执行导出');
    }
    return user.customerId;
  }

  /**
   * Per-user DB rate limit (5 req / 60s -> 429) and active concurrency guard (max 3 -> 400).
   * Avoids IP-based @Throttle which falsely blocks warehouses sharing one NAT IP.
   */
  private async enforceUserLimits(actorId: string): Promise<void> {
    if (!actorId) return;
    const windowStart = new Date(Date.now() - EXPORT_RATE_LIMIT_WINDOW_MS);
    const [recentCount, activeCount] = await Promise.all([
      this.prisma.exportJob.count({
        where: { createdBy: actorId, createdAt: { gte: windowStart } },
      }),
      this.prisma.exportJob.count({
        where: { createdBy: actorId, status: { in: ['PENDING', 'PROCESSING'] } },
      }),
    ]);

    if (recentCount >= EXPORT_RATE_LIMIT_MAX_REQUESTS) {
      throw new HttpException('导出请求过于频繁，请 1 分钟后再试', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (activeCount >= EXPORT_MAX_CONCURRENT_JOBS) {
      throw new BadRequestException('同时进行中的导出任务不能超过 3 个，请稍候');
    }
  }

  private async resolveContextForActor(actor?: Actor): Promise<ResolvedExportContext> {
    const actorId = actor?.sub ?? '';
    const actorRole = actor?.role ?? 'SUPER_ADMIN';

    if (actorRole === 'CUSTOMER') {
      const customerId = await this.resolveLiveCustomerId(actorId);
      return {
        actorId,
        actorRole,
        visibility: 'CUSTOMER',
        customerId,
        warehouseId: null,
        timezone: resolveExportTimezone(null),
      };
    }

    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) {
      throw new ForbiddenException('当前账号未分配所属仓库，无法执行导出');
    }
    const warehouseId = scope ?? null;
    const warehouse = warehouseId
      ? await this.prisma.warehouse.findUnique({
          where: { id: warehouseId },
          select: { timezone: true },
        })
      : null;

    return {
      actorId,
      actorRole,
      visibility: 'STAFF',
      customerId: null,
      warehouseId,
      timezone: resolveExportTimezone(warehouse?.timezone),
    };
  }

  private assertHandlerPolicyForActor(entityType: string, actor?: Actor): void {
    const handler = this.worker.getHandler(entityType);
    if (!handler) return;
    const actorRole = actor?.role ?? '';
    if (actorRole && !handler.allowedRoles.includes(actorRole)) {
      throw new ForbiddenException('当前角色无权访问该类型导出任务');
    }
    if (handler.humanSessionOnly && actor?.apiKeyId) {
      throw new ForbiddenException('API Key 无权访问该敏感导出任务，请使用用户登录凭证');
    }
  }

  private async assertJobAccess(
    job: {
      entityType: string;
      visibility: string;
      warehouseId: string | null;
      customerId: string | null;
      createdBy: string | null;
    },
    actor?: Actor,
  ): Promise<void> {
    const actorRole = actor?.role ?? '';
    const actorId = actor?.sub ?? '';

    this.assertHandlerPolicyForActor(job.entityType, actor);

    if (actorRole === 'CUSTOMER') {
      const resolvedCustomerId = await this.resolveLiveCustomerId(actorId);
      if (
        job.visibility !== 'CUSTOMER' ||
        job.customerId !== resolvedCustomerId ||
        job.createdBy !== actorId
      ) {
        throw new ForbiddenException('无权访问该导出任务');
      }
      return;
    }

    if (job.visibility !== 'STAFF') {
      throw new ForbiddenException('无权访问非员工可见的导出任务');
    }
    // Unconditionally enforce warehouse scope (even when job.warehouseId === null).
    assertWarehouseAccess(job.warehouseId);

    if (
      actor &&
      job.createdBy !== actorId &&
      !ELEVATED_STAFF_DOWNLOAD_ROLES.has(actorRole)
    ) {
      throw new ForbiddenException('无权访问他人创建的导出任务');
    }
  }

  async listJobs(actor?: Actor) {
    if (actor?.role === 'CUSTOMER') {
      const customerId = await this.resolveLiveCustomerId(actor.sub);
      const rows = await this.prisma.exportJob.findMany({
        where: {
          visibility: 'CUSTOMER',
          customerId,
          createdBy: actor.sub,
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: JOB_LIST_SELECT,
      });
      return rows.map(mapJobForList);
    }

    const scope = scopedWarehouseId();
    if (scope === NO_WAREHOUSE_SENTINEL) return [];

    const registered = this.worker.listHandlers?.() ?? [];
    const deniedEntityTypes: string[] = [];
    if (actor?.role && registered.length > 0) {
      for (const h of registered) {
        if (!h.allowedRoles.includes(actor.role) || (h.humanSessionOnly && actor.apiKeyId)) {
          deniedEntityTypes.push(h.entityType);
        }
      }
    }

    const where: Record<string, unknown> = {
      visibility: 'STAFF',
      ...(scope ? { warehouseId: scope } : {}),
      ...(deniedEntityTypes.length > 0 ? { entityType: { notIn: deniedEntityTypes } } : {}),
    };
    if (actor?.role && !ELEVATED_STAFF_DOWNLOAD_ROLES.has(actor.role)) {
      where.createdBy = actor.sub;
    }

    const rows = await this.prisma.exportJob.findMany({
      where: where as any,
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: JOB_LIST_SELECT,
    });
    return rows.map(mapJobForList);
  }

  async getJobDetail(id: string, actor?: Actor) {
    const job = await this.prisma.exportJob.findUnique({
      where: { id },
      select: JOB_LIST_SELECT,
    });
    if (!job) throw new NotFoundException('导出任务不存在');

    await this.assertJobAccess(job, actor);

    const { resultJson, ...rest } = job;
    return {
      ...rest,
      resultSummary: parseExportResultSummary(resultJson),
      result: parseExportResultPayload(resultJson),
    };
  }

  async createJob(dto: CreateExportJobDto, actor?: Actor) {
    const handler = this.worker.getHandler(dto.entityType);
    if (!handler) {
      throw new BadRequestException(`不支持的导出实体类型：${dto.entityType}`);
    }

    const ctx = await this.resolveContextForActor(actor);
    if (!handler.allowedRoles.includes(ctx.actorRole)) {
      throw new ForbiddenException('当前角色无权导出该类型数据');
    }
    if (handler.humanSessionOnly && actor?.apiKeyId) {
      throw new ForbiddenException('API Key 无权导出该敏感数据类型，请使用用户登录凭证');
    }

    const fileFormat = ((dto.fileFormat ?? 'XLSX').toUpperCase()) as ExportFileFormat;
    if (!handler.supportedFormats.includes(fileFormat)) {
      throw new BadRequestException(`该导出类型不支持格式 ${fileFormat}`);
    }

    if (ctx.visibility === 'CUSTOMER') {
      if (dto.templateId?.trim()) {
        throw new ForbiddenException('客户门户暂不支持使用内部导出模板');
      }
      const requestedCustId =
        typeof dto.filters?.customerId === 'string' ? dto.filters.customerId.trim() : '';
      if (requestedCustId && requestedCustId !== ctx.customerId) {
        throw new ForbiddenException('无权导出其他客户的数据');
      }
    }

    if (dto.templateId?.trim()) {
      const tpl = await this.prisma.orderExportTemplate.findUnique({
        where: { id: dto.templateId.trim() },
        select: { id: true },
      });
      if (!tpl) throw new NotFoundException('指定的导出模板不存在');
    }

    await this.enforceUserLimits(ctx.actorId);

    const sanitizedFilters = dto.filters ? { ...dto.filters } : undefined;
    if (ctx.visibility === 'CUSTOMER' && sanitizedFilters) {
      delete sanitizedFilters.customerId;
      delete sanitizedFilters.customerName;
    }

    const payload: ExportJobPayload = {
      filters: sanitizedFilters,
      selectedIds: dto.selectedIds?.length ? [...dto.selectedIds] : undefined,
      options: dto.options ? { ...dto.options } : undefined,
      templateId: ctx.visibility === 'CUSTOMER' ? undefined : dto.templateId?.trim() || undefined,
    };

    const totalMatched = await handler.count(payload, ctx, fileFormat);
    if (totalMatched === 0) {
      throw new BadRequestException('当前筛选条件下无可导出数据');
    }
    if (totalMatched > handler.maxRows) {
      throw new BadRequestException(
        `当前筛选条件下共匹配 ${totalMatched} 条记录，超过单次导出上限（${handler.maxRows} 条），请缩小筛选范围后重试`,
      );
    }

    const ext = extensionForFormat(fileFormat);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('export_job_no'))`;
      const prefix = dailyPrefix('EXP');
      const last = await tx.exportJob.findFirst({
        where: { jobNo: { startsWith: prefix } },
        orderBy: { jobNo: 'desc' },
        select: { jobNo: true },
      });
      const jobNo = nextDocNo(prefix, last?.jobNo ?? null);
      const fileName = `${jobNo}-${dto.entityType.toLowerCase()}.${ext}`;

      const job = await tx.exportJob.create({
        data: {
          jobNo,
          jobCategory: 'EXPORT',
          visibility: ctx.visibility as ExportVisibility,
          actorRole: ctx.actorRole,
          warehouseId: ctx.warehouseId,
          customerId: ctx.customerId,
          entityType: dto.entityType,
          fileFormat,
          templateId: payload.templateId ?? null,
          payloadJson: JSON.stringify(payload),
          fileName,
          status: 'PENDING',
          totalMatched,
          rowCount: 0,
          createdBy: ctx.actorId || null,
        },
        select: JOB_LIST_SELECT,
      });

      await this.opLog.log(
        {
          entityType: 'EXPORT_JOB',
          entityId: job.id,
          action: 'CREATE',
          afterData: {
            jobNo: job.jobNo,
            entityType: job.entityType,
            fileFormat: job.fileFormat,
            visibility: job.visibility,
            totalMatched: job.totalMatched,
          },
          description: `提交异步导出任务 ${job.jobNo}（${job.entityType} · ${job.fileFormat}，预计 ${job.totalMatched} 条）`,
          operatorId: ctx.actorId || undefined,
        },
        tx,
      );

      return mapJobForList(job);
    });

    return created;
  }

  /** Backward-compatible wrapper for `POST /api/v1/exports/orders`. */
  async createOrderExportJob(dto: CreateOrderExportJobDto, actor?: Actor) {
    return this.createJob(
      {
        entityType: 'OUTBOUND_ORDER',
        fileFormat: dto.fileFormat ?? 'CSV',
        templateId: dto.templateId,
        selectedIds: dto.selectedIds,
        filters: {
          status: dto.status,
          carrier: dto.carrier,
          platformBatchNo: dto.platformBatchNo,
          customerId: dto.customerId,
          customerName: dto.customerName,
          creator: dto.creator ?? dto.createdBy,
          dateField: dto.dateField,
          startDate: dto.startDate,
          endDate: dto.endDate,
          q: dto.q,
        },
        options: {
          exportMode: dto.exportMode,
        },
      },
      actor,
    );
  }

  async getJobDownload(id: string, actor?: Actor): Promise<JobDownloadStreamResult> {
    const job = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('导出任务不存在');

    await this.assertJobAccess(job, actor);

    if (job.status !== 'COMPLETED') {
      throw new BadRequestException('导出任务尚未完成，请稍候再试');
    }

    const format = ((job.fileFormat || 'CSV').toUpperCase()) as ExportFileFormat;
    const mimeType = MIME_TYPE_BY_FORMAT[format] ?? 'application/octet-stream';

    if (job.storageKey) {
      const okFile = await this.storage.exists(job.storageKey);
      if (!okFile) {
        throw new BadRequestException('导出文件已过期或已被清理，请点击重试重新生成');
      }
      const stream = await this.storage.getReadStream(job.storageKey);
      await this.opLog.log({
        entityType: 'EXPORT_JOB',
        entityId: job.id,
        action: 'DOWNLOAD',
        afterData: { jobNo: job.jobNo, fileName: job.fileName, fileFormat: job.fileFormat },
        description: `下载导出文件 ${job.jobNo}（${job.fileName}）`,
        operatorId: actor?.sub,
      });
      return {
        fileName: job.fileName,
        mimeType,
        fileSizeBytes: job.fileSizeBytes,
        stream,
      };
    }

    if (job.csvContent !== null) {
      await this.opLog.log({
        entityType: 'EXPORT_JOB',
        entityId: job.id,
        action: 'DOWNLOAD',
        afterData: { jobNo: job.jobNo, fileName: job.fileName, legacy: true },
        description: `下载历史导出文件 ${job.jobNo}（${job.fileName}）`,
        operatorId: actor?.sub,
      });
      return {
        fileName: job.fileName,
        mimeType: 'text/csv; charset=utf-8',
        legacyCsvContent: job.csvContent,
      };
    }

    throw new BadRequestException('导出文件已过期或无内容可下载，请点击重试重新生成');
  }

  async retryJob(id: string, actor?: Actor) {
    const job = await this.prisma.exportJob.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('导出任务不存在');

    await this.assertJobAccess(job, actor);

    if (job.status === 'PENDING' || job.status === 'PROCESSING') {
      throw new BadRequestException('导出任务正在队列或执行中，无需重复重试');
    }
    if (!this.worker.getHandler(job.entityType) || !job.payloadJson) {
      throw new BadRequestException('该历史任务不支持重试，请重新发起导出');
    }

    await this.enforceUserLimits(actor?.sub ?? '');

    const oldStorageKey = job.storageKey;
    const claimed = await this.prisma.exportJob.updateMany({
      where: { id, status: { in: ['FAILED', 'COMPLETED'] } },
      data: {
        status: 'PENDING',
        startedAt: null,
        completedAt: null,
        expiresAt: null,
        errorMessage: null,
        rowCount: 0,
        storageKey: null,
        fileSizeBytes: null,
        resultJson: null,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('任务状态已变更，请刷新后重试');
    }

    if (oldStorageKey) {
      await this.storage.delete(oldStorageKey);
    }

    const updated = await this.prisma.exportJob.findUniqueOrThrow({
      where: { id },
      select: JOB_LIST_SELECT,
    });

    await this.opLog.log({
      entityType: 'EXPORT_JOB',
      entityId: job.id,
      action: 'RETRY',
      afterData: { jobNo: job.jobNo, entityType: job.entityType },
      description: `重新提交导出任务 ${job.jobNo}`,
      operatorId: actor?.sub,
    });

    return mapJobForList(updated);
  }
}
