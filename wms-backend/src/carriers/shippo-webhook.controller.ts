import { Body, Controller, Headers, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { CarriersService } from './carriers.service';

/**
 * PRD-405: Public inbound Shippo Tracking Webhook receiver (`track_updated`).
 * Enforces HMAC-SHA256 signature verification (or query/header secret token match)
 * against SHIPPO_WEBHOOK_SECRET, deduplicates by event ID, and auto-signs DELIVERED orders.
 */
@Controller('connectors/shippo')
export class ShippoWebhookController {
  constructor(private readonly svc: CarriersService) {}

  @Public()
  @Post('webhooks/tracking')
  async onTrackingEvent(
    @Headers('x-shippo-signature') signatureHeader: string | undefined,
    @Headers('x-shippo-webhook-secret') secretHeader: string | undefined,
    @Query('token') tokenQuery: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleShippoTrackingWebhook({
        rawBody,
        signatureHeader,
        tokenHeaderOrQuery: secretHeader || tokenQuery,
        payload: payload as any,
      }),
    );
  }
}
