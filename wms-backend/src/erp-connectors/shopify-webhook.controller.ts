import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { ErpConnectorsService, type ShopifyOrderPayload } from './erp-connectors.service';

/**
 * P0-3: Public inbound Shopify Webhook receiver.
 * Authentication is strictly enforced via cryptographic X-Shopify-Hmac-Sha256
 * verification against the shop's encrypted webhookSecret in ErpIntegrationApp.
 */
@Controller('connectors/shopify')
export class ShopifyWebhookController {
  constructor(private readonly svc: ErpConnectorsService) {}

  @Public()
  @Post('webhooks/orders-paid')
  async onOrdersPaid(
    @Headers('x-shopify-shop-domain') shopDomain: string | undefined,
    @Headers('x-shopify-hmac-sha256') hmacHeader: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: ShopifyOrderPayload,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleShopifyOrdersPaidWebhook({
        shopDomain,
        hmacHeader,
        rawBody,
        payload,
      }),
    );
  }
}
