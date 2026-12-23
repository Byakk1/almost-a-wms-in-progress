import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { TransitOpsService } from './transit-ops.service';
import {
  CreatePickupOrderDto,
  CreateTransitDispatchDto,
  SchedulePickupDto,
} from './dto/transit-ops.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@RequireModule('fbaTransit')
@Controller('transit-ops')
export class TransitOpsController {
  constructor(private readonly svc: TransitOpsService) {}

  // ─── Pickups ────────────────────────────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('pickups')
  async listPickups(
    @Query('status') status?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.listPickups({ status, customerId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('pickups')
  async createPickup(@Body() body: CreatePickupOrderDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createPickup(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('pickups/:id/schedule')
  async schedulePickup(
    @Param('id') id: string,
    @Body() body: SchedulePickupDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.schedulePickup(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('pickups/:id/pick-up')
  async markPickedUp(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.markPickedUp(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('pickups/:id/convert-transit')
  async convertToTransit(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.convertPickupToTransit(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('pickups/:id/cancel')
  async cancelPickup(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancelPickup(id, req.user));
  }

  // ─── Transit Dispatches ─────────────────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('dispatches')
  async listDispatches(@Query('status') status?: string) {
    return ok(await this.svc.listDispatches(status));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('dispatches')
  async createDispatch(@Body() body: CreateTransitDispatchDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createDispatch(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('dispatches/:id/dispatch')
  async dispatchShipment(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.dispatchShipment(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('dispatches/:id/complete')
  async completeDispatch(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.completeDispatch(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('dispatches/:id/cancel')
  async cancelDispatch(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancelDispatch(id, req.user));
  }
}
