import * as http from 'node:http';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { PrismaService } from './prisma/prisma.service';
import { jwtRefreshSecret, jwtSecret } from './common/secrets';
import { resolveWorkerMode } from './common/worker-mode';

/**
 * PRD-408: Dedicated background worker entrypoint (no external Redis/Kafka/Jaeger required).
 *
 * Runs ScheduledJobsService (PostgreSQL JobLock + lease heartbeat) and ExportWorkerService
 * (`FOR UPDATE SKIP LOCKED`) in an isolated Node.js process so heavy exports, channel syncs,
 * and daily snapshots never compete with interactive API latency.
 *
 * Optional loopback-only health probe: set `WORKER_HEALTH_PORT=3002` for container
 * liveness/readiness checks (`/health/live`, `/health/ready`).
 */
export async function bootstrapWorker() {
  const logger = new Logger('WorkerBootstrap');
  // Ensure WORKER_MODE is explicitly `worker` when launched directly via `node dist/worker`.
  if (!process.env.WORKER_MODE) {
    process.env.WORKER_MODE = 'worker';
  }
  const mode = resolveWorkerMode();
  if (mode !== 'worker') {
    logger.warn(`Starting worker entrypoint with WORKER_MODE=${mode}; forcing worker behavior.`);
    process.env.WORKER_MODE = 'worker';
  }

  jwtSecret();
  jwtRefreshSecret();

  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();

  const prisma = app.get(PrismaService);
  let healthServer: http.Server | null = null;
  const healthPortRaw = process.env.WORKER_HEALTH_PORT?.trim();
  const healthPort = healthPortRaw ? Number(healthPortRaw) : 0;
  if (Number.isInteger(healthPort) && healthPort > 0 && healthPort <= 65535) {
    const handleHealthRequest = async (req: http.IncomingMessage, res: http.ServerResponse) => {
      const path = (req.url ?? '/').split('?')[0];
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      const timestamp = new Date().toISOString();
      if (req.method === 'GET' && path === '/health/live') {
        res.writeHead(200);
        res.end(JSON.stringify({ status: 'ok', workerMode: 'worker', timestamp }));
        return;
      }
      if (req.method === 'GET' && path === '/health/ready') {
        try {
          const t0 = Date.now();
          await prisma.$queryRaw`SELECT 1`;
          res.writeHead(200);
          res.end(
            JSON.stringify({
              status: 'ok',
              db: 'up',
              dbLatencyMs: Date.now() - t0,
              workerMode: 'worker',
              timestamp,
            }),
          );
        } catch {
          res.writeHead(503);
          res.end(JSON.stringify({ status: 'degraded', db: 'down', workerMode: 'worker', timestamp }));
        }
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ status: 'not_found' }));
    };
    healthServer = http.createServer((req, res) => {
      void handleHealthRequest(req, res).catch((err) => {
        logger.error(`Worker health probe error: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) {
          res.writeHead(500);
          res.end(JSON.stringify({ status: 'error' }));
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      healthServer!.once('error', reject);
      healthServer!.listen(healthPort, '127.0.0.1', () => resolve());
    });
    logger.log(`Worker loopback health probe listening on http://127.0.0.1:${healthPort}/health/ready`);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`Received ${signal}; draining Cherry WMS worker cleanly...`);
    if (healthServer) {
      await new Promise<void>((resolve) => healthServer.close(() => resolve()));
    }
    await app.close();
    process.exit(0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  logger.log('Cherry WMS standalone worker started (PostgreSQL JobLock + ExportWorker active).');
  return app;
}

if (require.main === module) {
  void bootstrapWorker().catch((err) => {
    console.error('Worker bootstrap failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
