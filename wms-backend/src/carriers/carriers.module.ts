import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module';
import { BillsModule } from '../bills/bills.module';
import { EvidenceModule } from '../evidence/evidence.module';
import { CarriersController } from './carriers.controller';
import { EasyPostWebhookController } from './easypost-webhook.controller';
import { ShippoWebhookController } from './shippo-webhook.controller';
import { CarriersService } from './carriers.service';

@Module({
  imports: [IntegrationsModule, BillsModule, EvidenceModule],
  controllers: [CarriersController, EasyPostWebhookController, ShippoWebhookController],
  providers: [CarriersService],
  exports: [CarriersService],
})
export class CarriersModule {}
