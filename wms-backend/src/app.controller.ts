import { Controller, Get, Query, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AppService } from './app.service';
import { Public } from './common/decorators/public.decorator';
import { PrismaService } from './prisma/prisma.service';

@Controller()
export class AppController {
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
    const timestamp = new Date().toISOString();
    if (mode === 'live') {
      return { status: 'ok', timestamp };
    }
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok', db: 'up', timestamp };
    } catch {
      throw new ServiceUnavailableException({
        status: 'degraded',
        db: 'down',
        timestamp,
      });
    }
  }
}
