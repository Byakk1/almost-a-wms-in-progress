import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { SerialsService } from './serials.service';
import { BindSerialsToOrderDto, UpdateSerialStatusDto } from './dto/serial.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('serials')
export class SerialsController {
  constructor(private readonly svc: SerialsService) {}

  @Roles(...STAFF_ROLES)
  @Get()
  async list(
    @Query('productId') productId?: string,
    @Query('sku') sku?: string,
    @Query('serialNo') serialNo?: string,
    @Query('status') status?: string,
    @Query('outboundOrderId') outboundOrderId?: string,
    @Query('receivingOrderId') receivingOrderId?: string,
  ) {
    return ok(
      await this.svc.list({ productId, sku, serialNo, status, outboundOrderId, receivingOrderId }),
    );
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('bind-outbound')
  async bindOutbound(@Body() body: BindSerialsToOrderDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.bindToOutboundOrder(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put(':id/status')
  async updateStatus(
    @Param('id') id: string,
    @Body() body: UpdateSerialStatusDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateStatus(id, body, req.user));
  }
}
