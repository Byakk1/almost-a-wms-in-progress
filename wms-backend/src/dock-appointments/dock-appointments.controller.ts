import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { DockAppointmentsService } from './dock-appointments.service';
import {
  CreateDockAppointmentDto,
  TransitionDockAppointmentDto,
  UpdateDockAppointmentDto,
} from './dto/dock-appointment.dto';
import type { Actor } from '../users/users.service';

@Controller('dock-appointments')
export class DockAppointmentsController {
  constructor(private readonly svc: DockAppointmentsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('month') month?: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('ownerUserId') ownerUserId?: string,
    @Query('mine') mine?: string,
    @Query('warehouseId') warehouseId?: string,
    @Req() req?: { user?: Actor },
  ) {
    return ok(
      await this.svc.list({ month, kind, status, ownerUserId, mine, warehouseId }, req?.user),
    );
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateDockAppointmentDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateDockAppointmentDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.update(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post(':id/status')
  async transitionStatus(
    @Param('id') id: string,
    @Body() body: TransitionDockAppointmentDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.transitionStatus(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.remove(id, req.user));
  }
}
