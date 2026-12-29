import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeRouteLabel } from './log-sanitizer';
import { resolveWorkerMode, type WorkerMode } from './worker-mode';

const LATENCY_BUCKETS_SEC = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;
const MAX_ROUTE_SERIES = 200;
const MAX_DURATION_WINDOW = 1000;

interface RouteSeries {
  method: string;
  route: string;
  statusClass: string;
  count: number;
}

export interface MetricsSnapshot {
  timestamp: string;
  workerMode: WorkerMode;
  uptimeSec: number;
  process: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
  };
  db: {
    up: boolean;
    latencyMs: number;
  };
  http: {
    totalRequests: number;
    errorRequests: number;
    slowRequests: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
  };
  queues: {
    outboxPendingOrRetrying: number;
    outboxDeadLetter: number;
    exportJobsPendingOrProcessing: number;
    inboundWebhookFailed: number;
    activeJobLocks: number;
    failedJobRuns24h: number;
  };
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function quantile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil(q * sortedAsc.length) - 1));
  return Math.round(sortedAsc[idx] * 100) / 100;
}

/**
 * PRD-408: Zero-external-dependency in-process observability & Prometheus metrics registry.
 * Tracks HTTP latency histograms (p50/p95/p99), slow/error counters, process memory,
 * DB readiness latency, and PostgreSQL queue/job depths without requiring Redis or Jaeger.
 */
@Injectable()
export class ObservabilityService {
  private readonly startedAtMs = Date.now();
  private readonly routeSeries = new Map<string, RouteSeries>();
  private readonly bucketCounts = new Array<number>(LATENCY_BUCKETS_SEC.length).fill(0);
  private readonly durationWindowMs: number[] = [];
  private durationSumSec = 0;
  private totalRequests = 0;
  private errorRequests = 0;
  private slowRequests = 0;

  constructor(@Optional() private readonly prisma?: PrismaService) {}

  resetForTests(): void {
    this.routeSeries.clear();
    this.bucketCounts.fill(0);
    this.durationWindowMs.length = 0;
    this.durationSumSec = 0;
    this.totalRequests = 0;
    this.errorRequests = 0;
    this.slowRequests = 0;
  }

  recordHttpRequest(params: {
    method: string;
    path: string;
    status: number;
    durationMs: number;
    slow: boolean;
  }): void {
    const method = (params.method || 'GET').toUpperCase().slice(0, 16);
    const route = normalizeRouteLabel(params.path);
    const statusClass = `${Math.floor((params.status || 500) / 100)}xx`;
    const durationMs = Math.max(0, Number.isFinite(params.durationMs) ? params.durationMs : 0);
    const durationSec = durationMs / 1000;

    this.totalRequests += 1;
    if (params.status >= 500) this.errorRequests += 1;
    if (params.slow) this.slowRequests += 1;
    this.durationSumSec += durationSec;

    for (let i = 0; i < LATENCY_BUCKETS_SEC.length; i += 1) {
      if (durationSec <= LATENCY_BUCKETS_SEC[i]) {
        this.bucketCounts[i] += 1;
      }
    }

    if (this.durationWindowMs.length >= MAX_DURATION_WINDOW) {
      this.durationWindowMs.shift();
    }
    this.durationWindowMs.push(durationMs);

    const key = `${method}|${route}|${statusClass}`;
    const existing = this.routeSeries.get(key);
    if (existing) {
      existing.count += 1;
    } else if (this.routeSeries.size < MAX_ROUTE_SERIES) {
      this.routeSeries.set(key, { method, route, statusClass, count: 1 });
    } else {
      const overflowKey = `${method}|/__other__|${statusClass}`;
      const overflow = this.routeSeries.get(overflowKey);
      if (overflow) overflow.count += 1;
      else this.routeSeries.set(overflowKey, { method, route: '/__other__', statusClass, count: 1 });
    }
  }

  private async collectDbAndQueueMetrics(): Promise<{
    db: { up: boolean; latencyMs: number };
    queues: MetricsSnapshot['queues'];
  }> {
    if (!this.prisma) {
      return {
        db: { up: false, latencyMs: 0 },
        queues: {
          outboxPendingOrRetrying: 0,
          outboxDeadLetter: 0,
          exportJobsPendingOrProcessing: 0,
          inboundWebhookFailed: 0,
          activeJobLocks: 0,
          failedJobRuns24h: 0,
        },
      };
    }

    const t0 = Date.now();
    let dbUp = false;
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      dbUp = true;
    } catch {
      dbUp = false;
    }
    const latencyMs = Date.now() - t0;

    if (!dbUp) {
      return {
        db: { up: false, latencyMs },
        queues: {
          outboxPendingOrRetrying: 0,
          outboxDeadLetter: 0,
          exportJobsPendingOrProcessing: 0,
          inboundWebhookFailed: 0,
          activeJobLocks: 0,
          failedJobRuns24h: 0,
        },
      };
    }

    const now = new Date();
    const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const safeCount = async (fn: () => Promise<number>): Promise<number> => {
      try {
        const val = await fn();
        return Number.isFinite(val) ? val : 0;
      } catch {
        return 0;
      }
    };

    const [
      outboxPendingOrRetrying,
      outboxDeadLetter,
      exportJobsPendingOrProcessing,
      inboundWebhookFailed,
      activeJobLocks,
      failedJobRuns24h,
    ] = await Promise.all([
      safeCount(() =>
        this.prisma!.outboxDelivery.count({ where: { status: { in: ['PENDING', 'FAILED'] } } }),
      ),
      safeCount(() => this.prisma!.outboxDelivery.count({ where: { status: 'DEAD_LETTER' } })),
      safeCount(() =>
        this.prisma!.exportJob.count({ where: { status: { in: ['PENDING', 'PROCESSING'] } } }),
      ),
      safeCount(() =>
        (this.prisma as any).inboundWebhookLog?.count
          ? (this.prisma as any).inboundWebhookLog.count({ where: { status: 'FAILED' } })
          : Promise.resolve(0),
      ),
      safeCount(() => this.prisma!.jobLock.count({ where: { lockedUntil: { gt: now } } })),
      safeCount(() =>
        this.prisma!.jobRun.count({ where: { ok: false, startedAt: { gte: since24h } } }),
      ),
    ]);

    return {
      db: { up: true, latencyMs },
      queues: {
        outboxPendingOrRetrying,
        outboxDeadLetter,
        exportJobsPendingOrProcessing,
        inboundWebhookFailed,
        activeJobLocks,
        failedJobRuns24h,
      },
    };
  }

  async getMetricsSnapshot(): Promise<MetricsSnapshot> {
    const mem = process.memoryUsage();
    const sorted = [...this.durationWindowMs].sort((a, b) => a - b);
    const { db, queues } = await this.collectDbAndQueueMetrics();
    return {
      timestamp: new Date().toISOString(),
      workerMode: resolveWorkerMode(),
      uptimeSec: Math.round((Date.now() - this.startedAtMs) / 1000),
      process: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
      db,
      http: {
        totalRequests: this.totalRequests,
        errorRequests: this.errorRequests,
        slowRequests: this.slowRequests,
        p50Ms: quantile(sorted, 0.5),
        p95Ms: quantile(sorted, 0.95),
        p99Ms: quantile(sorted, 0.99),
      },
      queues,
    };
  }

  async renderPrometheusText(): Promise<string> {
    const snap = await this.getMetricsSnapshot();
    const lines: string[] = [
      '# HELP cherry_wms_up Process liveness indicator (1 = up).',
      '# TYPE cherry_wms_up gauge',
      'cherry_wms_up 1',
      '# HELP cherry_wms_worker_mode_info Active WORKER_MODE label.',
      '# TYPE cherry_wms_worker_mode_info gauge',
      `cherry_wms_worker_mode_info{mode="${escapePromLabel(snap.workerMode)}"} 1`,
      '# HELP cherry_wms_process_uptime_seconds Process uptime in seconds.',
      '# TYPE cherry_wms_process_uptime_seconds gauge',
      `cherry_wms_process_uptime_seconds ${snap.uptimeSec}`,
      '# HELP cherry_wms_process_resident_memory_bytes Resident memory size in bytes.',
      '# TYPE cherry_wms_process_resident_memory_bytes gauge',
      `cherry_wms_process_resident_memory_bytes ${snap.process.rssBytes}`,
      '# HELP cherry_wms_nodejs_heap_used_bytes V8 heap used in bytes.',
      '# TYPE cherry_wms_nodejs_heap_used_bytes gauge',
      `cherry_wms_nodejs_heap_used_bytes ${snap.process.heapUsedBytes}`,
      '# HELP cherry_wms_db_up PostgreSQL connectivity probe (1 = up, 0 = down).',
      '# TYPE cherry_wms_db_up gauge',
      `cherry_wms_db_up ${snap.db.up ? 1 : 0}`,
      '# HELP cherry_wms_db_probe_duration_ms PostgreSQL SELECT 1 probe latency in milliseconds.',
      '# TYPE cherry_wms_db_probe_duration_ms gauge',
      `cherry_wms_db_probe_duration_ms ${snap.db.latencyMs}`,
      '# HELP cherry_wms_http_requests_total Total HTTP requests handled by method, normalized route, and status class.',
      '# TYPE cherry_wms_http_requests_total counter',
    ];

    const series = Array.from(this.routeSeries.values()).sort((a, b) =>
      `${a.method}:${a.route}:${a.statusClass}`.localeCompare(`${b.method}:${b.route}:${b.statusClass}`),
    );
    for (const s of series) {
      lines.push(
        `cherry_wms_http_requests_total{method="${escapePromLabel(s.method)}",route="${escapePromLabel(s.route)}",status_class="${escapePromLabel(s.statusClass)}"} ${s.count}`,
      );
    }

    lines.push(
      '# HELP cherry_wms_http_request_errors_total Total HTTP 5xx responses.',
      '# TYPE cherry_wms_http_request_errors_total counter',
      `cherry_wms_http_request_errors_total ${snap.http.errorRequests}`,
      '# HELP cherry_wms_http_slow_requests_total Total HTTP requests exceeding SLOW_REQUEST_MS.',
      '# TYPE cherry_wms_http_slow_requests_total counter',
      `cherry_wms_http_slow_requests_total ${snap.http.slowRequests}`,
      '# HELP cherry_wms_http_request_duration_seconds HTTP request duration histogram in seconds.',
      '# TYPE cherry_wms_http_request_duration_seconds histogram',
    );
    for (let i = 0; i < LATENCY_BUCKETS_SEC.length; i += 1) {
      lines.push(
        `cherry_wms_http_request_duration_seconds_bucket{le="${LATENCY_BUCKETS_SEC[i]}"} ${this.bucketCounts[i]}`,
      );
    }
    lines.push(
      `cherry_wms_http_request_duration_seconds_bucket{le="+Inf"} ${this.totalRequests}`,
      `cherry_wms_http_request_duration_seconds_sum ${Math.round(this.durationSumSec * 10000) / 10000}`,
      `cherry_wms_http_request_duration_seconds_count ${this.totalRequests}`,
      '# HELP cherry_wms_http_request_duration_ms_quantile Rolling window HTTP latency quantiles in milliseconds.',
      '# TYPE cherry_wms_http_request_duration_ms_quantile gauge',
      `cherry_wms_http_request_duration_ms_quantile{quantile="0.5"} ${snap.http.p50Ms}`,
      `cherry_wms_http_request_duration_ms_quantile{quantile="0.95"} ${snap.http.p95Ms}`,
      `cherry_wms_http_request_duration_ms_quantile{quantile="0.99"} ${snap.http.p99Ms}`,
      '# HELP cherry_wms_outbox_delivery_pending Outbox webhook deliveries waiting or retrying.',
      '# TYPE cherry_wms_outbox_delivery_pending gauge',
      `cherry_wms_outbox_delivery_pending ${snap.queues.outboxPendingOrRetrying}`,
      '# HELP cherry_wms_outbox_delivery_dead_letter Outbox webhook deliveries in DEAD_LETTER state.',
      '# TYPE cherry_wms_outbox_delivery_dead_letter gauge',
      `cherry_wms_outbox_delivery_dead_letter ${snap.queues.outboxDeadLetter}`,
      '# HELP cherry_wms_export_jobs_pending Async export jobs currently PENDING or PROCESSING.',
      '# TYPE cherry_wms_export_jobs_pending gauge',
      `cherry_wms_export_jobs_pending ${snap.queues.exportJobsPendingOrProcessing}`,
      '# HELP cherry_wms_inbound_webhook_failed Inbound channel/carrier webhooks in FAILED DLQ state.',
      '# TYPE cherry_wms_inbound_webhook_failed gauge',
      `cherry_wms_inbound_webhook_failed ${snap.queues.inboundWebhookFailed}`,
      '# HELP cherry_wms_job_locks_active Currently active PostgreSQL JobLock leases.',
      '# TYPE cherry_wms_job_locks_active gauge',
      `cherry_wms_job_locks_active ${snap.queues.activeJobLocks}`,
      '# HELP cherry_wms_job_runs_failed_24h Failed scheduled JobRun executions in the last 24 hours.',
      '# TYPE cherry_wms_job_runs_failed_24h gauge',
      `cherry_wms_job_runs_failed_24h ${snap.queues.failedJobRuns24h}`,
    );

    return `${lines.join('\n')}\n`;
  }
}
