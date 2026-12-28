import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { ErpConnectorsService } from './erp-connectors.service';

/**
 * PRD-405: Public inbound TikTok Shop Webhook receiver.
 * Verifies HMAC-SHA256 signature against the tenant app's encrypted webhookSecret
 * and records every attempt (success or failure) in InboundWebhookLog DLQ.
 */
@Controller('connectors/tiktok')
export class TikTokWebhookController {
  constructor(private readonly svc: ErpConnectorsService) {}

  @Public()
  @Post('webhooks')
  async onWebhookEvent(
    @Headers('x-tts-signature') ttsSignature: string | undefined,
    @Headers('authorization') authSignature: string | undefined,
    @Headers('x-tts-shop-id') shopHeader: string | undefined,
    @Headers('x-tts-event-id') eventId: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleTikTokShopWebhook({
        shopIdOrCipher:
          shopHeader ||
          (payload?.shop_id != null ? String(payload.shop_id) : undefined) ||
          (payload?.shop_cipher != null ? String(payload.shop_cipher) : undefined),
        signatureHeader: ttsSignature || authSignature,
        eventId: eventId || (payload?.tts_notification_id != null ? String(payload.tts_notification_id) : undefined),
        rawBody,
        payload,
      }),
    );
  }
}
