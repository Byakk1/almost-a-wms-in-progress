import { Module } from '@nestjs/common';
import { OutboundOrdersModule } from '../outbound-orders/outbound-orders.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ErpConnectorsService } from './erp-connectors.service';
import { ErpConnectorsController } from './erp-connectors.controller';
import { OpenErpController } from './open-erp.controller';
import { ShopifyWebhookController } from './shopify-webhook.controller';
import { WooCommerceWebhookController } from './woocommerce-webhook.controller';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';

@Module({
  imports: [OutboundOrdersModule, IntegrationsModule],
  controllers: [
    ErpConnectorsController,
    OpenErpController,
    ShopifyWebhookController,
    WooCommerceWebhookController,
  ],
  providers: [ErpConnectorsService, ShopifyFulfillmentService],
  exports: [ErpConnectorsService, ShopifyFulfillmentService],
})
export class ErpConnectorsModule {}
