import { Module } from '@nestjs/common';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';
import { CustomerPortalGuard } from './customer-portal.guard';
import { UnclaimedModule } from '../unclaimed/unclaimed.module';
import { OutboundOrdersModule } from '../outbound-orders/outbound-orders.module';
import { ReceivingOrdersModule } from '../receiving-orders/receiving-orders.module';
import { PrintingModule } from '../printing/printing.module';
import { FinanceOpsModule } from '../finance-ops/finance-ops.module';
import { OrgSystemModule } from '../org-system/org-system.module';
import { ExportsModule } from '../exports/exports.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ErpConnectorsModule } from '../erp-connectors/erp-connectors.module';
import { VasModule } from '../vas/vas.module';
import { EvidenceModule } from '../evidence/evidence.module';

@Module({
  imports: [
    UnclaimedModule,
    OutboundOrdersModule,
    ReceivingOrdersModule,
    PrintingModule,
    FinanceOpsModule,
    OrgSystemModule,
    ExportsModule,
    IntegrationsModule,
    ErpConnectorsModule,
    VasModule,
    EvidenceModule,
  ],
  controllers: [PortalController],
  providers: [PortalService, CustomerPortalGuard],
})
export class PortalModule {}
