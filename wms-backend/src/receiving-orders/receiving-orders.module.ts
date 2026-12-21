import { Module } from '@nestjs/common';
import { ReceivingOrdersController } from './receiving-orders.controller';
import { ReceivingOrdersService } from './receiving-orders.service';
import { ReceivingDiscrepanciesController } from './receiving-discrepancies.controller';
import { ReceivingDiscrepanciesService } from './receiving-discrepancies.service';
import { SerialsModule } from '../serials/serials.module';
import { IntegrationsModule } from '../integrations/integrations.module';

@Module({
  imports: [SerialsModule, IntegrationsModule],
  controllers: [ReceivingOrdersController, ReceivingDiscrepanciesController],
  providers: [ReceivingOrdersService, ReceivingDiscrepanciesService],
  exports: [ReceivingOrdersService, ReceivingDiscrepanciesService],
})
export class ReceivingOrdersModule {}
