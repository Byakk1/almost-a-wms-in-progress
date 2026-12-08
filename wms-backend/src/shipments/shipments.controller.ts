import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import {
  AddManifestOrdersDto,
  CreateShipmentManifestDto,
  HandoverManifestDto,
} from './dto/shipment-manifest.dto';
import { ShipmentsService } from './shipments.service';

@Controller('shipments')
export class ShipmentsController {
  constructor(private readonly svc: ShipmentsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('carrier') carrier?: string,
    @Query('keyword') keyword?: string,
  ) {
    const res = await this.svc.list({ page, pageSize, status, carrier, keyword });
    return { success: true, data: res.data, pagination: res.pagination, summary: res.summary };
  }

  // Declared before :id so "eligible-orders" is not captured as an id.
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get('eligible-orders')
  async eligibleOrders(
    @Query('carrier') carrier?: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    return ok(await this.svc.eligibleOrders({ carrier, warehouseId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post()
  async create(@Body() body: CreateShipmentManifestDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/orders')
  async addOrders(
    @Param('id') id: string,
    @Body() body: AddManifestOrdersDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.addOrders(id, body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Delete(':id/orders/:outboundOrderId')
  async removeOrder(
    @Param('id') id: string,
    @Param('outboundOrderId') outboundOrderId: string,
    @Req() req: { user: Actor },
  ) {
    return ok(
      await this.svc.removeOrder(id, outboundOrderId, {
        sub: req.user?.sub,
        email: req.user?.email,
      }),
    );
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/ready')
  async markReady(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.markReady(id, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/handover')
  async handover(
    @Param('id') id: string,
    @Body() body: HandoverManifestDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.handover(id, body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancel(id, { sub: req.user?.sub, email: req.user?.email }));
  }
}
