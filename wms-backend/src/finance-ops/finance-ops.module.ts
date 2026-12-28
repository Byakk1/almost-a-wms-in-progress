import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FeeModule } from '../fee/fee.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { FinanceTemplatesService } from './finance-templates.service';
import { ReceivablesService } from './receivables.service';
import { FinanceOpsController } from './finance-ops.controller';
import { CarrierReconciliationService } from './carrier-reconciliation.service';
import { CarrierReconciliationController } from './carrier-reconciliation.controller';
import { ProfitabilityService } from './profitability.service';
import { CreditNotesService } from './credit-notes.service';
import { GlobalFinanceService } from './global-finance.service';

@Module({
  imports: [PrismaModule, FeeModule, RateCardsModule, IntegrationsModule],
  controllers: [FinanceOpsController, CarrierReconciliationController],
  providers: [
    FinanceTemplatesService,
    ReceivablesService,
    CarrierReconciliationService,
    ProfitabilityService,
    CreditNotesService,
    GlobalFinanceService,
  ],
  exports: [
    FinanceTemplatesService,
    ReceivablesService,
    CarrierReconciliationService,
    ProfitabilityService,
    CreditNotesService,
    GlobalFinanceService,
  ],
})
export class FinanceOpsModule {}
