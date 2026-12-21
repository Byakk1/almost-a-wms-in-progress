import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { JobLockService } from './job-lock.service';
import { ScheduledJobsService } from './scheduled-jobs.service';

@Controller('integrations/jobs')
export class JobsController {
  constructor(
    private readonly lock: JobLockService,
    private readonly scheduler: ScheduledJobsService,
  ) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Get()
  async health() {
    return ok(await this.lock.getJobHealth());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':job/run')
  async runNow(@Param('job') job: string, @Body() body?: { fullSync?: boolean }) {
    return ok(await this.scheduler.runJobNow(job, { fullSync: Boolean(body?.fullSync) }));
  }
}
