import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { ErpConnectorsService } from './erp-connectors.service';

/**
 * PRD-405: Public inbound Temu Semi-Managed Webhook receiver.
 * Verifies HMAC-SHA256 signature against the tenant app's encrypted webhookSecret
 * and persists failed deliveries into InboundWebhookLog DLQ for one-click replay.
 */
@Controller('connectors/temu')
export class TemuWebhookController {
  constructor(private readonly svc: ErpConnectorsService) {}

  @Public()
  @Post('webhooks')
  async onWebhookEvent(
    @Headers('x-temu-signature') signatureHeader: string | undefined,
    @Headers('x-temu-app-key') appKeyHeader: string | undefined,
    @Headers('x-temu-event-id') eventId: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleTemuWebhook({
        appKeyOrMallId:
          appKeyHeader ||
          (payload?.app_key != null ? String(payload.app_key) : undefined) ||
          (payload?.mall_id != null ? String(payload.mall_id) : undefined),
        signatureHeader,
        eventId: eventId || (payload?.event_id != null ? String(payload.event_id) : undefined),
        rawBody,
        payload,
      }),
    );
  }
}
