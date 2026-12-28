import { Module } from '@nestjs/common';
import { OutboundOrdersController } from './outbound-orders.controller';
import { OutboundOrdersService } from './outbound-orders.service';
import { OutboundPricingService } from './outbound-pricing.service';
import { OutboundPackingService } from './outbound-packing.service';
import { OutboundLabelsBatchesService } from './outbound-labels-batches.service';
import { OutboundExceptionsService } from './outbound-exceptions.service';
import { OutboundSplitMergeService } from './outbound-split-merge.service';
import { CartonizationService } from './cartonization.service';
import { SerialsModule } from '../serials/serials.module';
import { WarehouseConfigModule } from '../warehouse-config/warehouse-config.module';
import { LogisticsModule } from '../logistics/logistics.module';
import { RateCardsModule } from '../rate-cards/rate-cards.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ShopifyFulfillmentService } from '../erp-connectors/shopify-fulfillment.service';

@Module({
  imports: [SerialsModule, WarehouseConfigModule, LogisticsModule, RateCardsModule, IntegrationsModule],
  controllers: [OutboundOrdersController],
  providers: [
    OutboundOrdersService,
    OutboundPricingService,
    OutboundPackingService,
    OutboundLabelsBatchesService,
    OutboundExceptionsService,
    OutboundSplitMergeService,
    CartonizationService,
    ShopifyFulfillmentService,
  ],
  exports: [OutboundOrdersService, CartonizationService, OutboundSplitMergeService],
})
export class OutboundOrdersModule {}
