import * as fs from 'node:fs';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { shouldRunBackgroundWorkers } from '../common/worker-mode';
import { LocalDiskExportStorage } from './export-storage.service';
import {
  extensionForFormat,
  resolveExportTimezone,
  type ExportEntityType,
  type ExportFileFormat,
  type ExportHandler,
  type ExportJobPayload,
  type ExportVisibility,
  type ResolvedExportContext,
} from './export.types';

export const STUCK_JOB_TIMEOUT_MS = 15 * 60 * 1000;
export const EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const POLL_INTERVAL_MS = 2_000;
const MAINTENANCE_INTERVAL_MS = 5 * 60 * 1000;
/** Heavy binary/merge jobs run in a dedicated concurrency-1 slot so they never head-of-line block CSV/XLSX exports. */
export const HEAVY_EXPORT_ENTITY_TYPES: readonly ExportEntityType[] = ['ORDER_LABEL_BATCH'];

@Injectable()
export class ExportWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExportWorkerService.name);
  private readonly handlers = new Map<ExportEntityType, ExportHandler>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private heavyPollTimer: ReturnType<typeof setInterval> | null = null;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private heavyPolling = false;
  private maintaining = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalDiskExportStorage,
  ) {}

  registerHandler(handler: ExportHandler): void {
    this.handlers.set(handler.entityType, handler);
  }

  getHandler(entityType: string): ExportHandler | undefined {
    return this.handlers.get(entityType as ExportEntityType);
  }

  listHandlers(): ExportHandler[] {
    return Array.from(this.handlers.values());
  }

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.EXPORT_WORKER === 'off' ||
      !shouldRunBackgroundWorkers()
    ) {
      return;
    }
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, POLL_INTERVAL_MS);
    this.pollTimer.unref?.();

    this.heavyPollTimer = setInterval(() => {
      void this.pollHeavyOnce();
    }, POLL_INTERVAL_MS);
    this.heavyPollTimer.unref?.();

    this.maintenanceTimer = setInterval(() => {
      void this.runMaintenance();
    }, MAINTENANCE_INTERVAL_MS);
    this.maintenanceTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heavyPollTimer) {
      clearInterval(this.heavyPollTimer);
      this.heavyPollTimer = null;
    }
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
  }

  private async claimNextPendingJobId(
    heavyOnly: boolean,
  ): Promise<{ id: string; alreadyClaimed: boolean } | null> {
    // Atomically select AND transition PENDING -> PROCESSING in a single SQL CTE
    // using FOR UPDATE SKIP LOCKED so multi-instance pollers never contend on the same job.
    if (typeof (this.prisma as { $queryRaw?: unknown }).$queryRaw === 'function') {
      try {
        const heavyList = HEAVY_EXPORT_ENTITY_TYPES as readonly string[];
        const startedAt = new Date();
        const rows = heavyOnly
          ? await this.prisma.$queryRaw<Array<{ id: string }>>`
              WITH next_job AS (
                SELECT "id" FROM "ExportJob"
                WHERE "status" = 'PENDING' AND "entityType" = ANY(${heavyList})
                ORDER BY "createdAt" ASC
                LIMIT 1
                FOR UPDATE SKIP LOCKED
              )
              UPDATE "ExportJob"
              SET "status" = 'PROCESSING', "startedAt" = ${startedAt}, "errorMessage" = NULL
              FROM next_job
              WHERE "ExportJob"."id" = next_job."id"
              RETURNING "ExportJob"."id"
            `
          : await this.prisma.$queryRaw<Array<{ id: string }>>`
              WITH next_job AS (
                SELECT "id" FROM "ExportJob"
                WHERE "status" = 'PENDING' AND NOT ("entityType" = ANY(${heavyList}))
                ORDER BY "createdAt" ASC
                LIMIT 1
                FOR UPDATE SKIP LOCKED
              )
              UPDATE "ExportJob"
              SET "status" = 'PROCESSING', "startedAt" = ${startedAt}, "errorMessage" = NULL
              FROM next_job
              WHERE "ExportJob"."id" = next_job."id"
              RETURNING "ExportJob"."id"
            `;
        return rows[0]?.id ? { id: rows[0].id, alreadyClaimed: true } : null;
      } catch {
        // Fallback below when mocked or non-PG adapter is active.
      }
    }

    const next = await this.prisma.exportJob.findFirst({
      where: {
        status: 'PENDING',
        entityType: heavyOnly
          ? { in: [...HEAVY_EXPORT_ENTITY_TYPES] }
          : { notIn: [...HEAVY_EXPORT_ENTITY_TYPES] },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    return next?.id ? { id: next.id, alreadyClaimed: false } : null;
  }

  async pollOnce(): Promise<boolean> {
    if (this.polling) return false;
    this.polling = true;
    try {
      const next = await this.claimNextPendingJobId(false);
      if (!next) return false;
      return await this.processJobById(next.id, next.alreadyClaimed);
    } catch (err) {
      this.logger.error(`Export worker poll error: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      this.polling = false;
    }
  }

  async pollHeavyOnce(): Promise<boolean> {
    if (this.heavyPolling) return false;
    this.heavyPolling = true;
    try {
      const next = await this.claimNextPendingJobId(true);
      if (!next) return false;
      return await this.processJobById(next.id, next.alreadyClaimed);
    } catch (err) {
      this.logger.error(`Export heavy worker poll error: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      this.heavyPolling = false;
    }
  }

  async runMaintenance(now = new Date()): Promise<{ recovered: number; cleaned: number }> {
    if (this.maintaining) return { recovered: 0, cleaned: 0 };
    this.maintaining = true;
    try {
      const recovered = await this.recoverStuckJobs(now);
      const cleaned = await this.cleanupExpiredJobs(now);
      return { recovered, cleaned };
    } catch (err) {
      this.logger.error(
        `Export maintenance error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { recovered: 0, cleaned: 0 };
    } finally {
      this.maintaining = false;
    }
  }

  /**
   * Stuck-job watchdog: checks `startedAt` (actual execution time), NEVER `createdAt`.
   */
  async recoverStuckJobs(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - STUCK_JOB_TIMEOUT_MS);
    const res = await this.prisma.exportJob.updateMany({
      where: {
        status: 'PROCESSING',
        startedAt: { lt: cutoff },
      },
      data: {
        status: 'FAILED',
        errorMessage: '导出任务执行超时（超过 15 分钟），请点击重试',
        completedAt: now,
      },
    });
    if (res.count > 0) {
      this.logger.warn(`Marked ${res.count} stuck export job(s) as FAILED (startedAt < ${cutoff.toISOString()})`);
    }
    return res.count;
  }

  /**
   * 7-day TTL cleanup: removes local disk artifacts past `expiresAt` while keeping DB audit rows.
   */
  async cleanupExpiredJobs(now = new Date()): Promise<number> {
    const expired = await this.prisma.exportJob.findMany({
      where: {
        status: 'COMPLETED',
        expiresAt: { lt: now },
        storageKey: { not: null },
      },
      select: { id: true, storageKey: true },
      take: 100,
    });
    let cleaned = 0;
    for (const job of expired) {
      if (job.storageKey) {
        await this.storage.delete(job.storageKey);
      }
      await this.prisma.exportJob.update({
        where: { id: job.id },
        data: { storageKey: null },
      });
      cleaned += 1;
    }
    return cleaned;
  }

  /**
   * Atomically claim and execute a single ExportJob by ID.
   * Safe for direct invocation in unit/E2E tests when timers are suppressed.
   */
  async processJobById(jobId: string, alreadyClaimed = false): Promise<boolean> {
    if (!alreadyClaimed) {
      const startedAt = new Date();
      const claimed = await this.prisma.exportJob.updateMany({
        where: { id: jobId, status: 'PENDING' },
        data: { status: 'PROCESSING', startedAt, errorMessage: null },
      });
      if (claimed.count === 0) return false;
    }

    const job = await this.prisma.exportJob.findUnique({ where: { id: jobId } });
    if (!job) return false;

    const handler = this.handlers.get(job.entityType as ExportEntityType);
    if (!handler) {
      await this.failJob(job.id, `未注册导出处理器：${job.entityType}`);
      return true;
    }

    let payload: ExportJobPayload = {};
    if (job.payloadJson) {
      try {
        payload = JSON.parse(job.payloadJson) as ExportJobPayload;
      } catch {
        await this.failJob(job.id, '导出任务参数解析失败');
        return true;
      }
    }
    if (job.templateId && !payload.templateId) {
      payload.templateId = job.templateId;
    }

    const warehouse = job.warehouseId
      ? await this.prisma.warehouse.findUnique({
          where: { id: job.warehouseId },
          select: { timezone: true },
        })
      : null;

    // Context is reconstructed strictly from persisted job columns — NEVER AsyncLocalStorage.
    const ctx: ResolvedExportContext = {
      actorId: job.createdBy ?? '',
      actorRole: job.actorRole ?? 'OPERATOR',
      visibility: (job.visibility === 'CUSTOMER' ? 'CUSTOMER' : 'STAFF') as ExportVisibility,
      customerId: job.visibility === 'CUSTOMER' ? (job.customerId ?? null) : null,
      warehouseId: job.warehouseId ?? null,
      timezone: resolveExportTimezone(warehouse?.timezone),
    };

    const fileFormat = (job.fileFormat || 'CSV').toUpperCase() as ExportFileFormat;
    const ext = extensionForFormat(fileFormat);
    const tempFilePath = await this.storage.createTempPath(`${job.jobNo}.${ext}`);

    try {
      let lastReported = 0;
      const onProgress = async (processedRows: number) => {
        if (processedRows <= lastReported) return;
        lastReported = processedRows;
        await this.prisma.exportJob.update({
          where: { id: job.id },
          data: { rowCount: processedRows },
        });
      };

      const result = await handler.writeToFile(payload, fileFormat, ctx, tempFilePath, onProgress);
      const storageKey = `${job.jobNo}-${job.id}.${ext}`;
      const stored = await this.storage.putFromFile(tempFilePath, storageKey);
      const completedAt = new Date();
      const expiresAt = new Date(completedAt.getTime() + EXPORT_TTL_MS);

      await this.prisma.exportJob.update({
        where: { id: job.id },
        data: {
          status: 'COMPLETED',
          fileName: result.fileName || job.fileName,
          rowCount: result.rowCount,
          storageKey: stored.storageKey,
          fileSizeBytes: stored.sizeBytes,
          resultJson: result.resultJson ?? null,
          completedAt,
          expiresAt,
          errorMessage: null,
        },
      });
      return true;
    } catch (err) {
      await fs.promises.unlink(tempFilePath).catch(() => undefined);
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Export job ${job.jobNo} (${job.id}) failed: ${msg}`);
      await this.failJob(job.id, msg);
      return true;
    }
  }

  private async failJob(jobId: string, errorMessage: string): Promise<void> {
    await this.prisma.exportJob.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        errorMessage: errorMessage.slice(0, 1000),
        completedAt: new Date(),
      },
    });
  }
}
