import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { IntegrationsService } from './integrations.service';
import { CreateWebhookDto, DispatchOutboxDto, EnqueueOutboxDto } from './dto/integrations.dto';
import type { Actor } from '../users/users.service';

@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly svc: IntegrationsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get('webhooks')
  async listWebhooks(@Query('customerId') customerId?: string) {
    return ok(await this.svc.listWebhooks({ customerId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('webhooks')
  async createWebhook(@Body() body: CreateWebhookDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createWebhook(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('webhooks/:id')
  async deleteWebhook(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deleteWebhook(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get('outbox')
  async listOutbox(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('customerId') customerId?: string,
  ) {
    const res = await this.svc.listOutbox({ page, pageSize, status, customerId });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('outbox/enqueue')
  async enqueue(@Body() body: EnqueueOutboxDto) {
    return ok(await this.svc.enqueueEvent(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('outbox/dispatch')
  async dispatch(@Body() body: DispatchOutboxDto) {
    return ok(await this.svc.dispatchOutbox(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('outbox/:id/retry')
  async retry(@Param('id') id: string) {
    return ok(await this.svc.retryDeadLetter(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get('deliveries')
  async listDeliveries(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('subscriptionId') subscriptionId?: string,
  ) {
    const res = await this.svc.listDeliveries({ page, pageSize, status, subscriptionId });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('deliveries/:id/retry')
  async retryDelivery(@Param('id') id: string) {
    return ok(await this.svc.retryDelivery(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Get('reconcile')
  async reconcile(@Query('date') date?: string) {
    return ok(await this.svc.dailyReconciliation(date));
  }
}
