import { Body, Controller, Headers, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Public } from '../common/decorators/public.decorator';
import { CarriersService } from './carriers.service';

/**
 * Milestone B: Public inbound EasyPost Webhook receiver.
 * Authentication is strictly enforced via X-Hmac-Signature (hmac-sha256-hex=...)
 * over the exact raw request body, with a 15-minute replay window and event-ID dedup.
 */
@Controller('connectors/easypost')
export class EasyPostWebhookController {
  constructor(private readonly svc: CarriersService) {}

  @Public()
  @Post('webhooks/tracking')
  async onTrackingEvent(
    @Headers('x-hmac-signature') signatureHeader: string | undefined,
    @Req() req: { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    return ok(
      await this.svc.handleEasyPostTrackingWebhook({
        rawBody,
        signatureHeader,
        payload: payload as any,
      }),
    );
  }
}
