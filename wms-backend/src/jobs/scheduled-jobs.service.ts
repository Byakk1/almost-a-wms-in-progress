import { BadRequestException, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ErpConnectorsService } from '../erp-connectors/erp-connectors.service';
import { StorageSnapshotService } from '../storage/storage-snapshot.service';
import { ReplenishmentService } from '../replenishment/replenishment.service';
import { WavesService } from '../waves/waves.service';
import { SystemModulesService } from '../common/system-modules.service';
import { shouldRunBackgroundWorkers } from '../common/worker-mode';
import { safeExternalFetch } from '../common/safe-http.util';
import { GlobalFinanceService } from '../finance-ops/global-finance.service';
import { JobLockService } from './job-lock.service';

export const REGISTERED_JOBS = [
  'outbox.fanout',
  'webhook.deliver',
  'shopify.pull',
  'shopify.inventory.push',
  'channel.pull',
  'channel.inventory.push',
  'storage.snapshot',
  'storage.snapshot.audit',
  'location.reservation.expire',
  'replenishment.scan',
  'wave.auto_dispatch',
  'ar.dunning',
  'fx.sync',
  'housekeeping.prune',
] as const;

export type RegisteredJobName = (typeof REGISTERED_JOBS)[number];

/**
 * S3-T1: Scheduled background jobs guarded by Postgres `JobLock` lease table.
 *
 * Automatic cron ticks are disabled when `JOBS_ENABLED=false` or inside Jest/test
 * environments (`NODE_ENV=test` / `JEST_WORKER_ID`) so test runs stay deterministic.
 * Operators and E2E scripts can always invoke `runJobNow(job)` explicitly.
 */
@Injectable()
export class ScheduledJobsService implements OnModuleInit {
  private readonly logger = new Logger(ScheduledJobsService.name);

  constructor(
    private readonly lock: JobLockService,
    private readonly prisma: PrismaService,
    private readonly integrations: IntegrationsService,
    private readonly erpConnectors: ErpConnectorsService,
    private readonly storageSnapshots: StorageSnapshotService,
    @Optional() private readonly replenishment?: ReplenishmentService,
    @Optional() private readonly waves?: WavesService,
    @Optional() private readonly systemModules?: SystemModulesService,
    @Optional() private readonly globalFinance?: GlobalFinanceService,
  ) {}

  private isCronEnabled(): boolean {
    if (!shouldRunBackgroundWorkers()) return false;
    if (process.env.JOBS_ENABLED === 'false') return false;
    if (process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID) return false;
    return true;
  }

  onModuleInit(): void {
    if (this.isCronEnabled() && process.env.SNAPSHOT_JOB !== 'off') {
      // Catch up today's storage snapshot shortly after boot (replaces main.ts setInterval).
      void this.runJobNow('storage.snapshot').catch((err) => {
        this.logger.warn(`Startup storage.snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  }

  @Cron('*/15 * * * * *')
  async tickOutboxFanout() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('outbox.fanout');
  }

  @Cron('*/15 * * * * *')
  async tickWebhookDeliver() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('webhook.deliver');
  }

  @Cron('*/5 * * * *')
  async tickShopifyPull() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('shopify.pull');
  }

  @Cron('*/2 * * * *')
  async tickShopifyInventoryPush() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('shopify.inventory.push');
  }

  @Cron('0 3 * * *')
  async tickShopifyInventoryFullSync() {
    if (!this.isCronEnabled()) return;
    await this.lock.runWithLock('shopify.inventory.push', 300, () =>
      this.erpConnectors.pushAllActiveShopifyInventory(true),
    );
  }

  @Cron('*/5 * * * *')
  async tickChannelPull() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('channel.pull');
  }

  @Cron('*/5 * * * *')
  async tickChannelInventoryPush() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('channel.inventory.push');
  }

  @Cron('5 0 * * *')
  async tickStorageSnapshot() {
    if (!this.isCronEnabled() || process.env.SNAPSHOT_JOB === 'off') return;
    await this.runJobNow('storage.snapshot');
  }

  @Cron('30 0 * * *')
  async tickStorageSnapshotAudit() {
    if (!this.isCronEnabled() || process.env.SNAPSHOT_JOB === 'off') return;
    await this.runJobNow('storage.snapshot.audit');
  }

  @Cron('*/1 * * * *')
  async tickExpireLocationReservations() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('location.reservation.expire');
  }

  @Cron('*/15 * * * *')
  async tickReplenishmentScan() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('replenishment.scan');
  }

  @Cron('*/10 * * * *')
  async tickWaveAutoDispatch() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('wave.auto_dispatch');
  }

  @Cron('0 8 * * *')
  async tickArDunning() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('ar.dunning');
  }

  @Cron('0 1 * * *')
  async tickFxSync() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('fx.sync');
  }

  @Cron('15 3 * * *')
  async tickHousekeepingPrune() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('housekeeping.prune');
  }

  /**
   * PRD-408: Bounded daily retention pruning (5,000-row chunks, max 20 chunks/table per run)
   * keeping operational telemetry tables bounded without blocking PostgreSQL autovacuum.
   * Preserves DEAD_LETTER outbox deliveries and FAILED inbound webhook DLQ rows for operator triage.
   */
  async pruneOperationalTables(opts?: {
    now?: Date;
    chunkSize?: number;
    maxChunksPerTable?: number;
    dryRun?: boolean;
  }): Promise<{
    dryRun: boolean;
    chunkSize: number;
    jobRunsDeleted: number;
    idempotencyRecordsDeleted: number;
    outboxDeliveriesDeleted: number;
    inboundWebhookLogsDeleted: number;
  }> {
    const now = opts?.now ?? new Date();
    const chunkSize = Math.max(100, Math.min(5000, Math.floor(opts?.chunkSize ?? 5000)));
    const maxChunks = Math.max(1, Math.min(50, Math.floor(opts?.maxChunksPerTable ?? 20)));
    const dryRun = Boolean(opts?.dryRun);

    const dayMs = 24 * 60 * 60 * 1000;
    const jobRunDays = Math.max(7, Number(process.env.PRUNE_JOB_RUN_DAYS ?? 30) || 30);
    const idempotencyDays = Math.max(1, Number(process.env.PRUNE_IDEMPOTENCY_DAYS ?? 7) || 7);
    const outboxDays = Math.max(7, Number(process.env.PRUNE_OUTBOX_DELIVERY_DAYS ?? 30) || 30);
    const webhookDays = Math.max(14, Number(process.env.PRUNE_INBOUND_WEBHOOK_DAYS ?? 60) || 60);

    const jobRunCutoff = new Date(now.getTime() - jobRunDays * dayMs);
    const idempotencyCutoff = new Date(now.getTime() - idempotencyDays * dayMs);
    const outboxCutoff = new Date(now.getTime() - outboxDays * dayMs);
    const webhookCutoff = new Date(now.getTime() - webhookDays * dayMs);

    const pruneDelegate = async (
      delegate: {
        findMany?: (args: any) => Promise<Array<{ id: string }>>;
        deleteMany?: (args: any) => Promise<{ count: number }>;
        count?: (args: any) => Promise<number>;
      } | undefined,
      where: Record<string, unknown>,
    ): Promise<number> => {
      if (!delegate) return 0;
      if (dryRun && typeof delegate.count === 'function') {
        return delegate.count({ where });
      }
      if (typeof delegate.findMany !== 'function' || typeof delegate.deleteMany !== 'function') {
        return 0;
      }
      let total = 0;
      for (let i = 0; i < maxChunks; i += 1) {
        const batch = await delegate.findMany({
          where,
          select: { id: true },
          take: chunkSize,
        });
        if (!batch.length) break;
        const ids = batch.map((r) => r.id);
        if (dryRun) {
          total += ids.length;
          break;
        }
        const deleted = await delegate.deleteMany({
          where: { id: { in: ids } },
        });
        total += deleted.count;
        if (batch.length < chunkSize) break;
      }
      return total;
    };

    const jobRunsDeleted = await pruneDelegate((this.prisma as any).jobRun, {
      startedAt: { lt: jobRunCutoff },
    });
    const idempotencyRecordsDeleted = await pruneDelegate((this.prisma as any).idempotencyRecord, {
      expiresAt: { lt: idempotencyCutoff },
    });
    const outboxDeliveriesDeleted = await pruneDelegate((this.prisma as any).outboxDelivery, {
      status: 'DELIVERED',
      deliveredAt: { lt: outboxCutoff },
    });
    const inboundWebhookLogsDeleted = await pruneDelegate((this.prisma as any).inboundWebhookLog, {
      status: { in: ['PROCESSED', 'REPLAYED'] },
      createdAt: { lt: webhookCutoff },
    });

    return {
      dryRun,
      chunkSize,
      jobRunsDeleted,
      idempotencyRecordsDeleted,
      outboxDeliveriesDeleted,
      inboundWebhookLogsDeleted,
    };
  }

  async expireOverdueLocationReservations(): Promise<{ expiredCount: number }> {
    const now = new Date();
    const res = await this.prisma.locationReservation.updateMany({
      where: {
        status: 'ACTIVE',
        expiresAt: { lte: now },
      },
      data: {
        status: 'EXPIRED',
        activeLocationLock: null,
      },
    });
    return { expiredCount: res.count };
  }

  /**
   * PRD-305: Audit daily storage snapshot continuity (default 7-day lookback).
   * When any calendar day is missing, publishes an idempotent pinned URGENT staff
   * Announcement and delivers an alert payload to OPS_ALERT_WEBHOOK_URL if configured.
   */
  async auditStorageSnapshots(lookbackDays = 7): Promise<{
    ok: boolean;
    missingDays: string[];
    announcementCreated: boolean;
    webhookDispatched: boolean;
  }> {
    const gap = await this.storageSnapshots.checkGaps(lookbackDays);
    if (!gap.missingDays || gap.missingDays.length === 0) {
      return { ok: true, missingDays: [], announcementCreated: false, webhookDispatched: false };
    }

    const todayTag = new Date().toISOString().slice(0, 10);
    const title = `[P0 运维告警] 仓租库存日快照缺失 (${todayTag})`;
    const content =
      `系统巡检发现近 ${lookbackDays} 天缺少 ${gap.missingDays.length} 天仓储库存日快照：` +
      `${gap.missingDays.join('、')}。` +
      `请立即检查定时任务（storage.snapshot）或手动补跑 take-storage-snapshot.ts，避免影响月结仓租准确性。`;

    let announcementCreated = false;
    if ((this.prisma as any).announcement?.findFirst && (this.prisma as any).announcement?.create) {
      const existing = await (this.prisma as any).announcement.findFirst({
        where: { title, status: 'PUBLISHED' },
        select: { id: true },
      });
      if (!existing) {
        await (this.prisma as any).announcement.create({
          data: {
            title,
            content,
            category: 'BILLING',
            audience: 'STAFF',
            priority: 'URGENT',
            isPinned: true,
            status: 'PUBLISHED',
            publishedAt: new Date(),
            createdBy: 'system:storage.snapshot.audit',
          },
        });
        announcementCreated = true;
      }
    }

    let webhookDispatched = false;
    const webhookUrl = process.env.OPS_ALERT_WEBHOOK_URL?.trim();
    if (webhookUrl) {
      try {
        const res = await safeExternalFetch(
          webhookUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: `${title}\n${content}`,
              msg_type: 'text',
              content: { text: `${title}\n${content}` },
              severity: 'CRITICAL',
              event: 'STORAGE_SNAPSHOT_GAP',
              title,
              missingDays: gap.missingDays,
              lookbackDays,
              checkedAt: new Date().toISOString(),
            }),
          },
          { allowHttp: false, timeoutMs: 5000 },
        );
        webhookDispatched = res.ok;
        if (!res.ok) {
          this.logger.warn(`OPS_ALERT_WEBHOOK_URL returned HTTP ${res.status}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`OPS_ALERT_WEBHOOK_URL dispatch failed: ${msg}`);
        if (err instanceof BadRequestException && /SSRF_(?:BLOCKED|REDIRECT_BLOCKED)/.test(msg)) {
          throw err;
        }
      }
    }

    this.logger.error(`[ALERT] Storage snapshot gap detected: ${gap.missingDays.join(', ')}`);
    return {
      ok: false,
      missingDays: gap.missingDays,
      announcementCreated,
      webhookDispatched,
    };
  }

  async runJobNow(job: string, opts?: { fullSync?: boolean }) {
    switch (job) {
      case 'outbox.fanout':
        return this.lock.runWithLock('outbox.fanout', 30, () =>
          this.integrations.fanoutOutboxEvents(100),
        );
      case 'webhook.deliver':
        return this.lock.runWithLock('webhook.deliver', 60, () =>
          this.integrations.deliverPendingDeliveries(50),
        );
      case 'shopify.pull':
        return this.lock.runWithLock('shopify.pull', 240, () =>
          this.erpConnectors.pullAllActiveShopifyApps(),
        );
      case 'shopify.inventory.push':
        return this.lock.runWithLock('shopify.inventory.push', 180, () =>
          this.erpConnectors.pushAllActiveShopifyInventory(Boolean(opts?.fullSync)),
        );
      case 'channel.pull':
        return this.lock.runWithLock('channel.pull', 240, () =>
          this.erpConnectors.pullAllActiveChannelApps(),
        );
      case 'channel.inventory.push':
        return this.lock.runWithLock('channel.inventory.push', 240, () =>
          this.erpConnectors.pushAllActiveChannelInventory(Boolean(opts?.fullSync)),
        );
      case 'storage.snapshot':
        if (this.systemModules && !(await this.systemModules.isModuleEnabled('billing'))) {
          return { acquired: false, result: { skipped: true, reason: 'BILLING_MODULE_DISABLED' } };
        }
        return this.lock.runWithLock('storage.snapshot', 120, () =>
          this.storageSnapshots.take(new Date()),
        );
      case 'storage.snapshot.audit':
        if (this.systemModules && !(await this.systemModules.isModuleEnabled('billing'))) {
          return { acquired: false, result: { skipped: true, reason: 'BILLING_MODULE_DISABLED' } };
        }
        return this.lock.runWithLock('storage.snapshot.audit', 60, () =>
          this.auditStorageSnapshots(7),
        );
      case 'location.reservation.expire':
        return this.lock.runWithLock('location.reservation.expire', 45, () =>
          this.expireOverdueLocationReservations(),
        );
      case 'replenishment.scan':
        return this.lock.runWithLock<unknown>('replenishment.scan', 90, async () =>
          this.replenishment ? this.replenishment.scanAndGenerate({}) : { skipped: true },
        );
      case 'wave.auto_dispatch':
        return this.lock.runWithLock<unknown>('wave.auto_dispatch', 90, async () =>
          this.waves ? this.waves.runDueTemplates() : { skipped: true },
        );
      case 'ar.dunning':
        if (this.systemModules && !(await this.systemModules.isModuleEnabled('billing'))) {
          return { acquired: false, result: { skipped: true, reason: 'BILLING_MODULE_DISABLED' } };
        }
        return this.lock.runWithLock<unknown>('ar.dunning', 180, async () =>
          this.globalFinance ? this.globalFinance.runArDunning({}) : { skipped: true },
        );
      case 'fx.sync':
        return this.lock.runWithLock<unknown>('fx.sync', 120, async () =>
          this.globalFinance ? this.globalFinance.syncFxRatesFromFeed({ source: 'ECB' }) : { skipped: true },
        );
      case 'housekeeping.prune':
        return this.lock.runWithLock<unknown>('housekeeping.prune', 300, async () =>
          this.pruneOperationalTables(),
        );
      default:
        throw new BadRequestException(
          `未知的后台调度任务：${job}（支持：${REGISTERED_JOBS.join(', ')}）`,
        );
    }
  }
}
