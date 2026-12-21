import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { ErpConnectorsService } from '../erp-connectors/erp-connectors.service';
import { StorageSnapshotService } from '../storage/storage-snapshot.service';
import { JobLockService } from './job-lock.service';

export const REGISTERED_JOBS = [
  'outbox.fanout',
  'webhook.deliver',
  'shopify.pull',
  'shopify.inventory.push',
  'storage.snapshot',
  'location.reservation.expire',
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
  ) {}

  private isCronEnabled(): boolean {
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

  @Cron('5 0 * * *')
  async tickStorageSnapshot() {
    if (!this.isCronEnabled() || process.env.SNAPSHOT_JOB === 'off') return;
    await this.runJobNow('storage.snapshot');
  }

  @Cron('*/1 * * * *')
  async tickExpireLocationReservations() {
    if (!this.isCronEnabled()) return;
    await this.runJobNow('location.reservation.expire');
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
      case 'storage.snapshot':
        return this.lock.runWithLock('storage.snapshot', 120, () =>
          this.storageSnapshots.take(new Date()),
        );
      case 'location.reservation.expire':
        return this.lock.runWithLock('location.reservation.expire', 45, () =>
          this.expireOverdueLocationReservations(),
        );
      default:
        throw new BadRequestException(
          `未知的后台调度任务：${job}（支持：${REGISTERED_JOBS.join(', ')}）`,
        );
    }
  }
}
