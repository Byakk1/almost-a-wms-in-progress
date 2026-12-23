import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { ErpConnectorsService } from './erp-connectors.service';

/**
 * Milestone B: Public inbound WooCommerce Webhook receiver.
 * Authentication is strictly enforced via base64 HMAC-SHA256 verification of
 * X-WC-Webhook-Signature against the shop's encrypted webhookSecret.
 */
@Controller('connectors/woocommerce')
export class WooCommerceWebhookController {
  constructor(private readonly svc: ErpConnectorsService) {}

  @Public()
  @Post('webhooks/orders')
  async onOrderEvent(
    @Headers('x-wc-webhook-source') sourceUrl: string | undefined,
    @Headers('x-wc-webhook-signature') signatureHeader: string | undefined,
    @Headers('x-wc-webhook-delivery-id') deliveryId: string | undefined,
    @Headers('x-wc-webhook-topic') topic: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleWooCommerceOrderWebhook({
        sourceUrl,
        signatureHeader,
        deliveryId,
        topic,
        rawBody,
        payload,
      }),
    );
  }
}
