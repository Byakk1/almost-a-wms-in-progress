import { Body, Controller, Param, Post, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { CarriersService } from './carriers.service';
import { GenerateLabelDto, ImportFuelActualsDto, TrackingWebhookDto } from './dto/carriers.dto';
import type { Actor } from '../users/users.service';

@Controller('carriers')
export class CarriersController {
  constructor(private readonly svc: CarriersService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/label')
  async generateLabel(
    @Param('id') id: string,
    @Body() body: GenerateLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.generateLabel(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tracking-webhook')
  async trackingWebhook(@Body() body: TrackingWebhookDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.ingestTrackingEvent(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('fuel-import')
  async importFuel(@Body() body: ImportFuelActualsDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.importFuelActuals(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('sync-issues')
  async syncIssues(@Req() req: { user: Actor }) {
    return ok(await this.svc.syncCarrierIssues(req.user));
  }
}
