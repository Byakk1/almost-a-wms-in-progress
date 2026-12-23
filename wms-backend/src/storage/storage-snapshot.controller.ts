import { RequireModule } from '../common/decorators/require-module.decorator';
import { BadRequestException, Controller, Get, Post, Query } from '@nestjs/common';
import { Roles } from '../common/decorators/roles.decorator';
import { ok } from '../common/api-response';
import { StorageSnapshotService } from './storage-snapshot.service';

@RequireModule('billing')
@Controller('storage-snapshots')
export class StorageSnapshotController {
  constructor(private readonly svc: StorageSnapshotService) {}

  /** Which days of a month have a snapshot — what the storage bill can cover. */
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Get()
  async list(@Query('period') period: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period ?? '')) {
      throw new BadRequestException('账期格式应为 YYYY-MM（period）');
    }
    return ok(await this.svc.listRuns(period));
  }

  /** Check recent calendar days for missing daily snapshots (for ops/monitoring). */
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Get('gaps')
  async gaps(@Query('days') days?: string) {
    const parsed = days === undefined || days === '' ? 7 : Number(days);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 90) {
      throw new BadRequestException('回溯天数 days 必须为 1–90 的整数');
    }
    return ok(await this.svc.checkGaps(Math.trunc(parsed)));
  }

  /** Take today's snapshot now. A no-op when today already has one. */
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('run')
  async run() {
    return ok(await this.svc.take());
  }
}
