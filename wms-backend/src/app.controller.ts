import { Controller, Get, Query, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AppService } from './app.service';
import { Public } from './common/decorators/public.decorator';
import { resolveWorkerMode } from './common/worker-mode';
import { PrismaService } from './prisma/prisma.service';

@Controller()
export class AppController {
  private readonly startedAtMs = Date.now();

  constructor(
    private readonly appService: AppService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /**
   * Liveness (`?mode=live`) and DB readiness (default) probe for Docker / edge load balancers.
   * Deliberately omits internal error strings or connection details from the response body.
   */
  @Public()
  @SkipThrottle()
  @Get('health')
  async health(@Query('mode') mode?: string) {
    if (mode === 'live') {
      return this.healthLive();
    }
    return this.healthReady();
  }

  /** PRD-408: Fast process liveness probe (zero DB dependency, safe for container restarts). */
  @Public()
  @SkipThrottle()
  @Get('health/live')
  healthLive() {
    return {
      status: 'ok',
      workerMode: resolveWorkerMode(),
      uptimeSec: Math.round((Date.now() - this.startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
    };
  }

  /** PRD-408: Readiness probe verifying PostgreSQL connectivity without leaking internal error details. */
  @Public()
  @SkipThrottle()
  @Get('health/ready')
  async healthReady() {
    const timestamp = new Date().toISOString();
    const workerMode = resolveWorkerMode();
    const t0 = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ok',
        db: 'up',
        dbLatencyMs: Date.now() - t0,
        workerMode,
        timestamp,
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'degraded',
        db: 'down',
        workerMode,
        timestamp,
      });
    }
  }
}
