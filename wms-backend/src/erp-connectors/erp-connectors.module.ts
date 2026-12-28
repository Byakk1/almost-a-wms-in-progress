import { Module } from '@nestjs/common';
import { OutboundOrdersModule } from '../outbound-orders/outbound-orders.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { ErpConnectorsService } from './erp-connectors.service';
import { ErpConnectorsController } from './erp-connectors.controller';
import { OpenErpController } from './open-erp.controller';
import { ShopifyWebhookController } from './shopify-webhook.controller';
import { WooCommerceWebhookController } from './woocommerce-webhook.controller';
import { TikTokWebhookController } from './tiktok-webhook.controller';
import { TemuWebhookController } from './temu-webhook.controller';
import { ShopifyFulfillmentService } from './shopify-fulfillment.service';
import { InboundWebhookLogService } from './inbound-webhook-log.service';

@Module({
  imports: [OutboundOrdersModule, IntegrationsModule],
  controllers: [
    ErpConnectorsController,
    OpenErpController,
    ShopifyWebhookController,
    WooCommerceWebhookController,
    TikTokWebhookController,
    TemuWebhookController,
  ],
  providers: [ErpConnectorsService, ShopifyFulfillmentService, InboundWebhookLogService],
  exports: [ErpConnectorsService, ShopifyFulfillmentService, InboundWebhookLogService],
})
export class ErpConnectorsModule {}
