import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { WcsService } from './wcs.service';
import {
  CompensateEquipmentTaskDto,
  CreateEquipmentTaskDto,
  EquipmentCallbackDto,
  SweepTimeoutsDto,
} from './dto/wcs.dto';
import type { Actor } from '../users/users.service';

@Controller('wcs')
export class WcsController {
  constructor(private readonly svc: WcsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('tasks')
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
  ) {
    const res = await this.svc.list({ page, pageSize, status });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tasks')
  async create(@Body() body: CreateEquipmentTaskDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tasks/:id/dispatch')
  async dispatch(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.dispatch(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tasks/:id/callback')
  async callback(
    @Param('id') id: string,
    @Body() body: EquipmentCallbackDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.callback(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('sweep-timeouts')
  async sweepTimeouts(@Body() body: SweepTimeoutsDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.sweepTimeouts(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tasks/:id/compensate')
  async compensate(
    @Param('id') id: string,
    @Body() body: CompensateEquipmentTaskDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.compensate(id, body, req.user));
  }
}
