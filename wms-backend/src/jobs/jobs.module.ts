import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ErpConnectorsModule } from '../erp-connectors/erp-connectors.module';
import { StorageModule } from '../storage/storage.module';
import { ReplenishmentModule } from '../replenishment/replenishment.module';
import { WavesModule } from '../waves/waves.module';
import { FinanceOpsModule } from '../finance-ops/finance-ops.module';
import { JobLockService } from './job-lock.service';
import { ScheduledJobsService } from './scheduled-jobs.service';
import { JobsController } from './jobs.controller';

@Module({
  imports: [IntegrationsModule, ErpConnectorsModule, StorageModule, ReplenishmentModule, WavesModule, FinanceOpsModule],
  controllers: [JobsController],
  providers: [JobLockService, ScheduledJobsService],
  exports: [JobLockService, ScheduledJobsService],
})
export class JobsModule {}
