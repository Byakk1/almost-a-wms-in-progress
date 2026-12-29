jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => undefined,
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { AppController } from '../app.controller';
import { AppService } from '../app.service';
import { ExportWorkerService } from '../exports/export-worker.service';
import { JobLockService } from '../jobs/job-lock.service';
import { REGISTERED_JOBS, ScheduledJobsService } from '../jobs/scheduled-jobs.service';
import { StorageSnapshotService } from '../storage/storage-snapshot.service';
import { ALLOW_METRICS_TOKEN_KEY } from './decorators/allow-metrics-token.decorator';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { RequestLoggingInterceptor } from './interceptors/request-logging.interceptor';
import {
  normalizeRouteLabel,
  redactLogPayload,
  redactString,
  sanitizePathForLog,
  sanitizeRequestId,
} from './log-sanitizer';
import { MetricsController } from './metrics.controller';
import { ObservabilityService } from './observability.service';
import { resolveWorkerMode, shouldRunBackgroundWorkers, shouldServeHttpApi } from './worker-mode';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SAFE_UPGRADE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'safe-upgrade.mjs');
const SAFE_UPGRADE_URL = pathToFileURL(SAFE_UPGRADE_SCRIPT).href;

function runNodeEsm<T = unknown>(code: string): T {
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`ESM eval failed (exit ${res.status}):\n${res.stderr}\n${res.stdout}`);
  }
  const lines = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return JSON.parse(lines[lines.length - 1] ?? '') as T;
}

describe('PRD-408: Distributed Worker, Observability Security & Rollback 2.0', () => {
  const origWorkerMode = process.env.WORKER_MODE;
  const origMetricsToken = process.env.METRICS_TOKEN;
  const origNodeEnv = process.env.NODE_ENV;
  const origSlowMs = process.env.SLOW_REQUEST_MS;
  const origStructLogs = process.env.STRUCTURED_HTTP_LOGS;

  afterEach(() => {
    if (origWorkerMode === undefined) delete process.env.WORKER_MODE;
    else process.env.WORKER_MODE = origWorkerMode;
    if (origMetricsToken === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = origMetricsToken;
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;
    if (origSlowMs === undefined) delete process.env.SLOW_REQUEST_MS;
    else process.env.SLOW_REQUEST_MS = origSlowMs;
    if (origStructLogs === undefined) delete process.env.STRUCTURED_HTTP_LOGS;
    else process.env.STRUCTURED_HTTP_LOGS = origStructLogs;
  });

  describe('1. WORKER_MODE isolation (all | api | worker) without external broker', () => {
    it('resolves all/api/worker cleanly and rejects invalid WORKER_MODE fail-fast', () => {
      expect(resolveWorkerMode(undefined)).toBe('all');
      expect(resolveWorkerMode('')).toBe('all');
      expect(resolveWorkerMode('ALL')).toBe('all');
      expect(resolveWorkerMode('api')).toBe('api');
      expect(resolveWorkerMode('worker')).toBe('worker');
      expect(() => resolveWorkerMode('redis-worker')).toThrow(/Invalid WORKER_MODE/);

      expect(shouldRunBackgroundWorkers('all')).toBe(true);
      expect(shouldRunBackgroundWorkers('worker')).toBe(true);
      expect(shouldRunBackgroundWorkers('api')).toBe(false);

      expect(shouldServeHttpApi('all')).toBe(true);
      expect(shouldServeHttpApi('api')).toBe(true);
      expect(shouldServeHttpApi('worker')).toBe(false);
    });

    it('suppresses ExportWorkerService polling timers when WORKER_MODE=api', () => {
      process.env.NODE_ENV = 'production';
      process.env.WORKER_MODE = 'api';
      const setIntervalSpy = jest.spyOn(global, 'setInterval');
      const svc = new ExportWorkerService({} as any, {} as any);
      svc.onModuleInit();
      expect(setIntervalSpy).not.toHaveBeenCalled();

      process.env.WORKER_MODE = 'worker';
      svc.onModuleInit();
      expect(setIntervalSpy).toHaveBeenCalledTimes(3);
      svc.onModuleDestroy();
      setIntervalSpy.mockRestore();
    });
  });

  describe('2. JobLockService lease-renewal heartbeat & housekeeping.prune', () => {
    it('extends active PostgreSQL lease via heartbeat during long jobs and releases cleanly on completion', async () => {
      let extendCalls = 0;
      const prisma: any = {
        $queryRaw: jest.fn().mockImplementation((strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('INSERT INTO "JobLock"')) return Promise.resolve([{ job: 'storage.snapshot' }]);
          if (sql.includes('UPDATE "JobLock"')) {
            extendCalls += 1;
            return Promise.resolve([{ job: 'storage.snapshot' }]);
          }
          return Promise.resolve([]);
        }),
        $executeRaw: jest.fn().mockResolvedValue(1),
        jobRun: {
          create: jest.fn().mockResolvedValue({ id: 'run-1' }),
          update: jest.fn().mockResolvedValue({}),
        },
      };

      const lockSvc = new JobLockService(prisma);
      const res = await lockSvc.runWithLock(
        'storage.snapshot',
        15,
        async () => {
          await new Promise((r) => setTimeout(r, 260));
          return { ok: true };
        },
        'worker-test-1',
        { heartbeatIntervalMs: 100 },
      );

      expect(res.acquired).toBe(true);
      expect(res.result).toEqual({ ok: true });
      expect(extendCalls).toBeGreaterThanOrEqual(1);
      expect(res.heartbeatRenewals).toBeGreaterThanOrEqual(1);
      expect(prisma.$executeRaw).toHaveBeenCalledTimes(1); // released cleanly in finally
    });

    it('prunes expired telemetry rows in bounded chunks while preserving DEAD_LETTER/FAILED DLQ records and supporting dryRun', async () => {
      expect(REGISTERED_JOBS).toContain('housekeeping.prune');
      const deletedWhereArgs: any[] = [];
      const findManyWhereArgs: any[] = [];

      const makeDelegate = (ids: string[]) => {
        let remaining = [...ids];
        return {
          count: jest.fn().mockImplementation(() => Promise.resolve(remaining.length)),
          findMany: jest.fn().mockImplementation((args: any) => {
            findManyWhereArgs.push(args.where);
            return Promise.resolve(remaining.slice(0, args.take).map((id) => ({ id })));
          }),
          deleteMany: jest.fn().mockImplementation((args: any) => {
            deletedWhereArgs.push(args.where);
            const set = new Set(args.where.id.in);
            const before = remaining.length;
            remaining = remaining.filter((id) => !set.has(id));
            return Promise.resolve({ count: before - remaining.length });
          }),
        };
      };

      const prisma: any = {
        jobRun: makeDelegate(['jr-1', 'jr-2', 'jr-3']),
        idempotencyRecord: makeDelegate(['idemp-1']),
        outboxDelivery: makeDelegate(['ob-1', 'ob-2']),
        inboundWebhookLog: makeDelegate(['wh-1']),
      };

      const scheduler = new ScheduledJobsService(
        { runWithLock: jest.fn((_job, _ttl, fn) => fn()) } as any,
        prisma,
        {} as any,
        {} as any,
        {} as any,
      );

      const dry = await scheduler.pruneOperationalTables({ dryRun: true });
      expect(dry.dryRun).toBe(true);
      expect(dry.jobRunsDeleted).toBe(3);
      expect(dry.outboxDeliveriesDeleted).toBe(2);
      expect(deletedWhereArgs).toHaveLength(0);

      const live = await scheduler.pruneOperationalTables({ chunkSize: 100, dryRun: false });
      expect(live.dryRun).toBe(false);
      expect(live.jobRunsDeleted).toBe(3);
      expect(live.idempotencyRecordsDeleted).toBe(1);
      expect(live.outboxDeliveriesDeleted).toBe(2);
      expect(live.inboundWebhookLogsDeleted).toBe(1);

      // Verify DLQ preservation filters
      expect(findManyWhereArgs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ status: 'DELIVERED' }),
          expect.objectContaining({ status: { in: ['PROCESSED', 'REPLAYED'] } }),
        ]),
      );
    });
  });

  describe('3. Per-warehouse batched StorageSnapshotService.take()', () => {
    it('batches snapshots per warehouse using each warehouse IANA timezone and cleans up partial runs on failure', async () => {
      const insertedRows: any[] = [];
      const txMock = {
        inventory: {
          findMany: jest.fn().mockImplementation(({ where }: any) => {
            if (where.warehouseId === 'wh-tor') {
              return Promise.resolve([
                {
                  id: 'inv-tor',
                  warehouseId: 'wh-tor',
                  customerId: 'c1',
                  productId: 'p1',
                  storageType: 'DROPSHIP',
                  totalQty: 2,
                  inboundDate: new Date('2025-03-11T02:00:00.000Z'), // March 10 local in Toronto
                  createdAt: new Date('2025-03-11T02:00:00.000Z'),
                  product: { length: 100, width: 100, height: 100, dimensionUnit: 'cm' },
                },
              ]);
            }
            return Promise.resolve([
              {
                id: 'inv-syd',
                warehouseId: 'wh-syd',
                customerId: 'c2',
                productId: 'p2',
                storageType: 'FBA',
                totalQty: 4,
                inboundDate: new Date('2025-03-11T02:00:00.000Z'), // March 11 local in Sydney
                createdAt: new Date('2025-03-11T02:00:00.000Z'),
                product: { length: 50, width: 50, height: 50, dimensionUnit: 'cm' },
              },
            ]);
          }),
        },
        inventoryDailySnapshot: {
          createMany: jest.fn(({ data }: any) => {
            insertedRows.push(...data);
            return Promise.resolve({ count: data.length });
          }),
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        inventorySnapshotRun: {
          deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      };

      const prisma: any = {
        warehouse: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'wh-tor', timezone: 'America/Toronto' },
            { id: 'wh-syd', timezone: 'Australia/Sydney' },
          ]),
        },
        inventorySnapshotRun: {
          findUnique: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({}),
          update: jest.fn().mockResolvedValue({}),
        },
        inventory: { findMany: jest.fn() },
        inventoryDailySnapshot: { createMany: jest.fn() },
        $transaction: jest.fn((cb: any) => cb(txMock)),
      };

      const svc = new StorageSnapshotService(prisma);
      const res = await svc.take(new Date('2025-03-11T16:00:00.000Z'));

      expect(res.taken).toBe(true);
      expect(res.rowCount).toBe(2);
      expect((res as any).warehousesProcessed).toBe(2);
      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      const torRow = insertedRows.find((r) => r.warehouseId === 'wh-tor');
      const sydRow = insertedRows.find((r) => r.warehouseId === 'wh-syd');
      // At 2025-03-11T16:00Z: Toronto is Mar 11 (inbound Mar 10 -> age 2), Sydney is Mar 12 (inbound Mar 11 -> age 2)
      expect(torRow.ageDays).toBe(2);
      expect(sydRow.ageDays).toBe(2);
    });
  });

  describe('4. Health probes (/health/live, /health/ready) & Protected /metrics security boundary', () => {
    it('serves /health/live without DB and returns 503 without leaking DB error details on /health/ready failure', async () => {
      const okPrisma: any = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
      const ctrlOk = new AppController(new AppService(), okPrisma);
      const live = ctrlOk.healthLive();
      expect(live.status).toBe('ok');
      expect(live.workerMode).toBe('all');
      expect(okPrisma.$queryRaw).not.toHaveBeenCalled();

      const ready = await ctrlOk.healthReady();
      expect(ready.status).toBe('ok');
      expect(ready.db).toBe('up');
      expect(typeof ready.dbLatencyMs).toBe('number');

      const failingPrisma: any = {
        $queryRaw: jest.fn().mockRejectedValue(new Error('password authentication failed for user cherry')),
      };
      const ctrlFail = new AppController(new AppService(), failingPrisma);
      try {
        await ctrlFail.healthReady();
        throw new Error('Expected ServiceUnavailableException');
      } catch (err: any) {
        expect(err).toBeInstanceOf(ServiceUnavailableException);
        const body = JSON.stringify(err.getResponse());
        expect(body).toContain('"db":"down"');
        expect(body).not.toContain('password');
        expect(body).not.toContain('cherry');
      }
    });

    it('blocks unauthenticated / short-token / wrong-token access to /metrics and accepts valid >=16 char METRICS_TOKEN', async () => {
      const reflector = new Reflector();
      const makeCtx = (headers: Record<string, string>) => {
        const req: any = { headers };
        return {
          req,
          ctx: {
            getHandler: () => MetricsController.prototype.prometheusMetrics,
            getClass: () => MetricsController,
            switchToHttp: () => ({ getRequest: () => req }),
          } as any,
        };
      };

      const jwtService: any = {
        verify: jest.fn().mockImplementation(() => {
          throw new Error('invalid jwt');
        }),
      };
      const guard = new JwtAuthGuard(reflector, jwtService, {} as any);

      // Verify metadata: NEVER @Public(), ALWAYS @AllowMetricsToken()
      expect(reflector.getAllAndOverride(IS_PUBLIC_KEY, [MetricsController.prototype.prometheusMetrics, MetricsController])).toBeFalsy();
      expect(reflector.getAllAndOverride(ALLOW_METRICS_TOKEN_KEY, [MetricsController.prototype.prometheusMetrics, MetricsController])).toBe(true);

      // 1) Unauthenticated with METRICS_TOKEN unset -> 401
      delete process.env.METRICS_TOKEN;
      await expect(guard.canActivate(makeCtx({}).ctx)).rejects.toThrow(UnauthorizedException);

      // 2) Short accidental token ("true") is rejected even if sent verbatim
      process.env.METRICS_TOKEN = 'true';
      await expect(guard.canActivate(makeCtx({ 'x-metrics-token': 'true' }).ctx)).rejects.toThrow(UnauthorizedException);

      // 3) Valid >=16 char token rejects wrong header and accepts exact X-Metrics-Token or Bearer
      process.env.METRICS_TOKEN = 'cherry-metrics-prod-token-9f8e7d6c5b4a';
      await expect(
        guard.canActivate(makeCtx({ 'x-metrics-token': 'wrong-token-000000000000' }).ctx),
      ).rejects.toThrow(UnauthorizedException);

      const viaHeader = makeCtx({ 'x-metrics-token': 'cherry-metrics-prod-token-9f8e7d6c5b4a' });
      await expect(guard.canActivate(viaHeader.ctx)).resolves.toBe(true);
      expect(viaHeader.req.user.role).toBe('SUPER_ADMIN');
      expect(viaHeader.req.user.isMetricsToken).toBe(true);

      const viaBearer = makeCtx({ authorization: 'Bearer cherry-metrics-prod-token-9f8e7d6c5b4a' });
      await expect(guard.canActivate(viaBearer.ctx)).resolves.toBe(true);
    });

    it('renders Prometheus exposition v0.0.4 metrics with normalized route labels and DB/queue gauges', async () => {
      const prisma: any = {
        $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
        outboxDelivery: { count: jest.fn().mockResolvedValueOnce(4).mockResolvedValueOnce(1) },
        exportJob: { count: jest.fn().mockResolvedValue(2) },
        inboundWebhookLog: { count: jest.fn().mockResolvedValue(3) },
        jobLock: { count: jest.fn().mockResolvedValue(1) },
        jobRun: { count: jest.fn().mockResolvedValue(0) },
      };

      const obs = new ObservabilityService(prisma);
      obs.recordHttpRequest({
        method: 'GET',
        path: '/api/v1/outbound-orders/550e8400-e29b-41d4-a716-446655440000?email=alice@client.com',
        status: 200,
        durationMs: 120,
        slow: false,
      });
      obs.recordHttpRequest({
        method: 'POST',
        path: '/api/v1/bills/OB-261228-0001/pay',
        status: 500,
        durationMs: 850,
        slow: true,
      });

      const prom = await obs.renderPrometheusText();
      expect(prom).toContain('# TYPE cherry_wms_http_requests_total counter');
      expect(prom).toContain('route="/api/v1/outbound-orders/:id"');
      expect(prom).toContain('route="/api/v1/bills/:docNo/pay"');
      expect(prom).not.toContain('alice@client.com');
      expect(prom).not.toContain('550e8400-e29b-41d4-a716-446655440000');
      expect(prom).toContain('cherry_wms_http_request_errors_total 1');
      expect(prom).toContain('cherry_wms_http_slow_requests_total 1');
      expect(prom).toContain('cherry_wms_outbox_delivery_pending 4');
      expect(prom).toContain('cherry_wms_outbox_delivery_dead_letter 1');
      expect(prom).toContain('cherry_wms_export_jobs_pending 2');
      expect(prom).toContain('cherry_wms_inbound_webhook_failed 3');
      expect(prom).toContain('cherry_wms_db_up 1');
    });
  });

  describe('5. Trace X-Request-Id sanitization & PII/secret log redaction', () => {
    it('prevents X-Request-Id log injection and redacts Authorization, Cookie, secrets, and customer PII', () => {
      expect(sanitizeRequestId('req_abc-123.45')).toBe('req_abc-123.45');
      const injected = sanitizeRequestId('abc\r\n{"forged":"log"}');
      expect(injected).not.toContain('\n');
      expect(injected).toMatch(/^[0-9a-f-]{36}$/);

      expect(sanitizePathForLog('/api/v1/customers?token=secret123&email=bob@acme.com')).toBe('/api/v1/customers');
      expect(normalizeRouteLabel('/api/v1/customers/clx1234567890abcdefghijkl/bills')).toBe(
        '/api/v1/customers/:id/bills',
      );

      const scrubbed = redactLogPayload({
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        cookie: 'cherry_wms_rt=super-secret-cookie',
        email: 'vip@merchant.com',
        phone: '+1-416-555-0199',
        recipientAddress: '123 Main St',
        address: '123 Main St',
        nested: {
          passwordHash: '$2b$10$abc',
          note: 'Failed connecting to postgresql://cherry:TopSecret99@db:5432/wms for alice@buyer.io',
        },
      });
      expect(scrubbed.authorization).toBe('[REDACTED]');
      expect(scrubbed.cookie).toBe('[REDACTED]');
      expect(scrubbed.email).toBe('[REDACTED]');
      expect(scrubbed.phone).toBe('[REDACTED]');
      expect(scrubbed.address).toBe('[REDACTED]');
      expect(scrubbed.nested.passwordHash).toBe('[REDACTED]');
      expect(scrubbed.nested.note).not.toContain('TopSecret99');
      expect(scrubbed.nested.note).not.toContain('alice@buyer.io');
      expect(redactString('Authorization: Bearer superSecretJwt123456')).not.toContain('superSecretJwt123456');
      expect(redactString('sent Bearer superSecretJwt123456')).toContain('Bearer [REDACTED]');
    });

    it('attaches sanitized X-Request-Id and logs structured JSON without headers/cookies/PII', (done) => {
      process.env.STRUCTURED_HTTP_LOGS = 'true';
      process.env.SLOW_REQUEST_MS = '500';
      const obs = new ObservabilityService();
      const interceptor = new RequestLoggingInterceptor(obs);
      const logSpy = jest.spyOn((interceptor as any).logger, 'log').mockImplementation(() => undefined);

      const headersSent: Record<string, string> = {};
      const req: any = {
        method: 'GET',
        originalUrl: '/api/v1/customers?email=leak@example.com&token=abc',
        headers: {
          'x-request-id': 'trace-ok-99',
          authorization: 'Bearer super-secret-jwt-value',
          cookie: 'cherry_wms_rt=secret-refresh-cookie',
        },
        user: {
          sub: 'user-1',
          email: 'staff@warehouse.com',
          role: 'WAREHOUSE_ADMIN',
          warehouseId: 'wh-1',
        },
      };
      const res: any = {
        statusCode: 200,
        setHeader: (k: string, v: string) => {
          headersSent[k] = v;
        },
      };
      const ctx: any = {
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
      };

      interceptor.intercept(ctx, { handle: () => of({ ok: true }) }).subscribe({
        complete: () => {
          expect(headersSent['X-Request-Id']).toBe('trace-ok-99');
          expect(req.requestId).toBe('trace-ok-99');
          expect(logSpy).toHaveBeenCalledTimes(1);
          const loggedLine = String(logSpy.mock.calls[0][0]);
          const parsed = JSON.parse(loggedLine);
          expect(parsed.requestId).toBe('trace-ok-99');
          expect(parsed.warehouseId).toBe('wh-1');
          expect(parsed.path).toBe('/api/v1/customers');
          expect(loggedLine).not.toContain('super-secret-jwt-value');
          expect(loggedLine).not.toContain('secret-refresh-cookie');
          expect(loggedLine).not.toContain('leak@example.com');
          expect(loggedLine).not.toContain('staff@warehouse.com');
          logSpy.mockRestore();
          done();
        },
      });
    });
  });

  describe('6. Safe Backup, Manifest, Evidence Checksum & Dry-Run Rollback Drill (safe-upgrade.mjs)', () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-wms-prd408-'));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('supports standalone backup --dry-run --include-evidence, manifest image rollback --dry-run, and evidence checksum verification', () => {
      const envFile = path.join(tmpDir, '.env');
      fs.writeFileSync(envFile, 'POSTGRES_USER=cherry\nPOSTGRES_DB=cherry_wms\nWMS_HTTP_PORT=8080\n', 'utf8');

      // 1) Standalone backup --dry-run --include-evidence
      const backupDry = spawnSync(
        process.execPath,
        [
          SAFE_UPGRADE_SCRIPT,
          'backup',
          '--dry-run',
          '--include-evidence',
          '--env-file',
          envFile,
          '--backup-dir',
          path.join(tmpDir, 'bk'),
        ],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(backupDry.status).toBe(0);
      expect(backupDry.stdout).toContain('[DRY-RUN]');
      expect(backupDry.stdout).toContain('12-table TOC');
      expect(backupDry.stdout).toContain('/app/data/evidence');
      expect(fs.existsSync(path.join(tmpDir, 'bk'))).toBe(false);

      // 2) Write synthetic dump + evidence archive + manifest, verify both, then run rollback --dry-run
      const dumpFile = path.join(tmpDir, 'pre-upgrade-20261228-120000.dump');
      const evFile = `${dumpFile}.evidence.tar.gz`;
      fs.writeFileSync(dumpFile, Buffer.from('PGDMP-prd408-test'));
      fs.writeFileSync(evFile, Buffer.from('GZIP-evidence-test'));

      runNodeEsm(`
        import { writeSha256Sidecar, writeUpgradeManifest } from ${JSON.stringify(SAFE_UPGRADE_URL)};
        const d = writeSha256Sidecar(${JSON.stringify(dumpFile)});
        const e = writeSha256Sidecar(${JSON.stringify(evFile)});
        writeUpgradeManifest(${JSON.stringify(dumpFile)}, {
          mode: 'compose',
          dumpSha256: d.digest,
          images: {
            backend: { imageRef: 'ghcr.io/byakk1/cherry-wms-backend:2.0.0', imageId: 'sha256:aaa111' },
            frontend: { imageRef: 'ghcr.io/byakk1/cherry-wms-frontend:2.0.0', imageId: 'sha256:bbb222' },
          },
          evidenceArchive: { file: ${JSON.stringify(path.basename(evFile))}, sha256: e.digest },
        });
        console.log(JSON.stringify({ ok: true }));
      `);

      const verifyOk = spawnSync(
        process.execPath,
        [SAFE_UPGRADE_SCRIPT, 'verify-backup', '--backup', dumpFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(verifyOk.status).toBe(0);
      expect(verifyOk.stdout).toContain('BACKUP OK');
      expect(verifyOk.stdout).toContain('Evidence OK');

      // Rollback --dry-run succeeds without --yes, verifies SHA-256, and prints image rollback targets
      const rollbackDry = spawnSync(
        process.execPath,
        [SAFE_UPGRADE_SCRIPT, 'rollback', '--backup', dumpFile, '--dry-run', '--env-file', envFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(rollbackDry.status).toBe(0);
      expect(rollbackDry.stdout).toContain('[DRY-RUN]');
      expect(rollbackDry.stdout).toContain('without deleting any Docker volumes');
      expect(rollbackDry.stdout).toContain('restore pre-upgrade backend image tag (sha256:aaa111 -> ghcr.io/byakk1/cherry-wms-backend:2.0.0)');

      // Tampering evidence archive causes verify-backup to fail-closed
      fs.appendFileSync(evFile, 'CORRUPT');
      const verifyBad = spawnSync(
        process.execPath,
        [SAFE_UPGRADE_SCRIPT, 'verify-backup', '--backup', dumpFile],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      );
      expect(verifyBad.status).not.toBe(0);
      expect(verifyBad.stderr).toContain('SHA-256 checksum mismatch');
    });

    it('redacts PGPASSWORD, METRICS_TOKEN, Bearer tokens, and DB URLs from stderr outputs', () => {
      const res = runNodeEsm<{ out: string }>(`
        import { redactSensitiveText } from ${JSON.stringify(SAFE_UPGRADE_URL)};
        const out = redactSensitiveText(
          'PGPASSWORD=myDbPass123 METRICS_TOKEN=tok9999999999999999 Bearer abcdefgh123456 postgresql://cherry:secret99@db:5432/wms',
        );
        console.log(JSON.stringify({ out }));
      `);
      expect(res.out).not.toContain('myDbPass123');
      expect(res.out).not.toContain('tok9999999999999999');
      expect(res.out).not.toContain('abcdefgh123456');
      expect(res.out).not.toContain('secret99');
    });
  });
});
