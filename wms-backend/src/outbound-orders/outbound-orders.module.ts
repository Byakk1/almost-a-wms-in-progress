import { Module } from '@nestjs/common';
import { OutboundOrdersController } from './outbound-orders.controller';
import { OutboundOrdersService } from './outbound-orders.service';
import { SerialsModule } from '../serials/serials.module';
import { WarehouseConfigModule } from '../warehouse-config/warehouse-config.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ShopifyFulfillmentService } from '../erp-connectors/shopify-fulfillment.service';

@Module({
  imports: [SerialsModule, WarehouseConfigModule, LogisticsModule, RateCardsModule, IntegrationsModule],
  controllers: [OutboundOrdersController],
  providers: [OutboundOrdersService, ShopifyFulfillmentService],
  exports: [OutboundOrdersService],
})
export class OutboundOrdersModule {}
