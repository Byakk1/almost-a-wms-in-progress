import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { resolveWorkerMode } from '../common/worker-mode';

export interface RunWithLockResult<T> {
  acquired: boolean;
  job: string;
  ownerId: string;
  heartbeatRenewals?: number;
  result?: T;
  error?: string;
}

/**
 * S3-T1: Lease-table distributed job lock (`JobLock` + `JobRun`).
 *
 * Uses a single atomic INSERT ... ON CONFLICT DO UPDATE ... WHERE lockedUntil < NOW()
 * instead of session-level pg_try_advisory_lock, so it is 100% safe under Prisma
 * connection pooling and PgBouncer transaction pooling (zero lock leaks on connection
 * swap or worker crash — crashed owners auto-expire via TTL).
 */
@Injectable()
export class JobLockService {
  private readonly logger = new Logger(JobLockService.name);
  readonly defaultOwnerId = `${os.hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

  constructor(private readonly prisma: PrismaService) {}

  async acquire(job: string, ttlSeconds: number, ownerId = this.defaultOwnerId): Promise<boolean> {
    const safeTtl = Math.max(5, Math.min(3600, Math.floor(ttlSeconds)));
    const rows = await this.prisma.$queryRaw<Array<{ job: string }>>`
      INSERT INTO "JobLock" ("job", "ownerId", "lockedUntil", "updatedAt")
      VALUES (${job}, ${ownerId}, NOW() + (${safeTtl} * INTERVAL '1 second'), NOW())
      ON CONFLICT ("job") DO UPDATE
        SET "ownerId" = EXCLUDED."ownerId",
            "lockedUntil" = EXCLUDED."lockedUntil",
            "updatedAt" = NOW()
        WHERE "JobLock"."lockedUntil" < NOW()
      RETURNING "job"
    `;
    return Array.isArray(rows) && rows.length > 0;
  }

  async extendLock(job: string, ttlSeconds: number, ownerId = this.defaultOwnerId): Promise<boolean> {
    const safeTtl = Math.max(5, Math.min(3600, Math.floor(ttlSeconds)));
    const rows = await this.prisma.$queryRaw<Array<{ job: string }>>`
      UPDATE "JobLock"
      SET "lockedUntil" = NOW() + (${safeTtl} * INTERVAL '1 second'),
          "updatedAt" = NOW()
      WHERE "job" = ${job} AND "ownerId" = ${ownerId} AND "lockedUntil" > NOW()
      RETURNING "job"
    `;
    return Array.isArray(rows) && rows.length > 0;
  }

  async release(job: string, ownerId = this.defaultOwnerId): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "JobLock"
      SET "lockedUntil" = NOW(), "updatedAt" = NOW()
      WHERE "job" = ${job} AND "ownerId" = ${ownerId}
    `;
  }

  async runWithLock<T>(
    job: string,
    ttlSeconds: number,
    fn: () => Promise<T>,
    ownerId = this.defaultOwnerId,
    options?: { heartbeatIntervalMs?: number },
  ): Promise<RunWithLockResult<T>> {
    const safeTtl = Math.max(5, Math.min(3600, Math.floor(ttlSeconds)));
    const acquired = await this.acquire(job, safeTtl, ownerId);
    if (!acquired) {
      return { acquired: false, job, ownerId };
    }

    const run = await this.prisma.jobRun.create({
      data: {
        job,
        ownerId,
        startedAt: new Date(),
      },
    });

    // PRD-408: Automatic lease-renewal heartbeat every TTL/3 so long-running jobs
    // (storage.snapshot, channel.pull, housekeeping.prune) never lose mutual exclusion.
    const heartbeatMs = Math.max(
      100,
      Math.floor(options?.heartbeatIntervalMs ?? (safeTtl * 1000) / 3),
    );
    let heartbeatRenewals = 0;
    let renewing = false;
    const heartbeatTimer = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void this.extendLock(job, safeTtl, ownerId)
        .then((extended) => {
          if (extended) {
            heartbeatRenewals += 1;
          } else {
            this.logger.warn(`JobLock heartbeat could not renew "${job}" (lease lost or expired).`);
          }
        })
        .catch((err) => {
          this.logger.warn(
            `JobLock heartbeat error for "${job}": ${err instanceof Error ? err.message : String(err)}`,
          );
        })
        .finally(() => {
          renewing = false;
        });
    }, heartbeatMs);
    heartbeatTimer.unref?.();

    try {
      const result = await fn();
      const detail =
        result !== undefined
          ? JSON.stringify(result).slice(0, 1000)
          : null;
      await this.prisma.jobRun.update({
        where: { id: run.id },
        data: {
          finishedAt: new Date(),
          ok: true,
          detail,
        },
      });
      return { acquired: true, job, ownerId, heartbeatRenewals, result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Scheduled job "${job}" failed: ${msg}`);
      await this.prisma.jobRun.update({
        where: { id: run.id },
        data: {
          finishedAt: new Date(),
          ok: false,
          detail: msg.slice(0, 1000),
        },
      });
      return { acquired: true, job, ownerId, heartbeatRenewals, error: msg };
    } finally {
      clearInterval(heartbeatTimer);
      await this.release(job, ownerId).catch((releaseErr) => {
        this.logger.warn(
          `Failed releasing JobLock "${job}": ${releaseErr instanceof Error ? releaseErr.message : String(releaseErr)}`,
        );
      });
    }
  }

  async getJobHealth() {
    const now = new Date();
    const [locks, recentRuns, pendingDeliveries, dlqDeliveries] = await Promise.all([
      this.prisma.jobLock.findMany({ orderBy: { job: 'asc' } }),
      this.prisma.jobRun.findMany({ orderBy: { startedAt: 'desc' }, take: 50 }),
      this.prisma.outboxDelivery.count({
        where: { status: { in: ['PENDING', 'FAILED'] } },
      }),
      this.prisma.outboxDelivery.count({ where: { status: 'DEAD_LETTER' } }),
    ]);

    const latestByJob = new Map<string, (typeof recentRuns)[number]>();
    for (const r of recentRuns) {
      if (!latestByJob.has(r.job)) latestByJob.set(r.job, r);
    }

    const lockMap = new Map(locks.map((l) => [l.job, l]));
    const jobNames = Array.from(
      new Set([
        'outbox.fanout',
        'webhook.deliver',
        'shopify.pull',
        'shopify.inventory.push',
        'storage.snapshot',
        'location.reservation.expire',
        'ar.dunning',
        'fx.sync',
        'housekeeping.prune',
        ...lockMap.keys(),
        ...latestByJob.keys(),
      ]),
    ).sort();

    const jobs = jobNames.map((name) => {
      const lock = lockMap.get(name);
      const lastRun = latestByJob.get(name);
      return {
        job: name,
        isLocked: Boolean(lock && lock.lockedUntil > now),
        ownerId: lock?.ownerId ?? null,
        lockedUntil: lock?.lockedUntil ?? null,
        lastStartedAt: lastRun?.startedAt ?? null,
        lastFinishedAt: lastRun?.finishedAt ?? null,
        lastOk: lastRun?.ok ?? null,
        lastDetail: lastRun?.detail ?? null,
      };
    });

    return {
      workerMode: resolveWorkerMode(),
      jobs,
      recentRuns,
      deliveryQueue: {
        pendingOrRetrying: pendingDeliveries,
        deadLetter: dlqDeliveries,
      },
    };
  }
}
