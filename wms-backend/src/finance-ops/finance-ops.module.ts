import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FeeModule } from '../fee/fee.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { FinanceTemplatesService } from './finance-templates.service';
import { ReceivablesService } from './receivables.service';
import { FinanceOpsController } from './finance-ops.controller';
import { CarrierReconciliationService } from './carrier-reconciliation.service';
import { CarrierReconciliationController } from './carrier-reconciliation.controller';

@Module({
  imports: [PrismaModule, FeeModule, RateCardsModule],
  controllers: [FinanceOpsController, CarrierReconciliationController],
  providers: [FinanceTemplatesService, ReceivablesService, CarrierReconciliationService],
  exports: [FinanceTemplatesService, ReceivablesService, CarrierReconciliationService],
})
export class FinanceOpsModule {}
