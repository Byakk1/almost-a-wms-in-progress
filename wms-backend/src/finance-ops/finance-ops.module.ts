import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FeeModule } from '../fee/fee.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { FinanceTemplatesService } from './finance-templates.service';
import { ReceivablesService } from './receivables.service';
import { FinanceOpsController } from './finance-ops.controller';
import { CarrierReconciliationService } from './carrier-reconciliation.service';
import { CarrierReconciliationController } from './carrier-reconciliation.controller';
import { ProfitabilityService } from './profitability.service';

@Module({
  imports: [PrismaModule, FeeModule, RateCardsModule],
  controllers: [FinanceOpsController, CarrierReconciliationController],
  providers: [FinanceTemplatesService, ReceivablesService, CarrierReconciliationService, ProfitabilityService],
  exports: [FinanceTemplatesService, ReceivablesService, CarrierReconciliationService, ProfitabilityService],
})
export class FinanceOpsModule {}
