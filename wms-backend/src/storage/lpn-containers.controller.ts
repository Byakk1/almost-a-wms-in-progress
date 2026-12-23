import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import { LpnContainersService } from './lpn-containers.service';
import { CreateLpnContainerDto, MoveLpnLocationDto } from './lpn-containers.dto';

@RequireModule('fbaTransit')
@Controller('lpn-containers')
export class LpnContainersController {
  constructor(private readonly svc: LpnContainersService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('status') status?: string,
    @Query('containerType') containerType?: string,
    @Query('customerId') customerId?: string,
    @Query('q') q?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.list({ status, containerType, customerId, q, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post()
  async create(@Body() body: CreateLpnContainerDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put(':id/location')
  async moveLocation(
    @Param('id') id: string,
    @Body() body: MoveLpnLocationDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.moveLocation(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/stage')
  async stage(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.transitionStatus(id, 'STAGED', req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/unstage')
  async unstage(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.transitionStatus(id, 'IN_STORAGE', req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/dispatch')
  async dispatch(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.transitionStatus(id, 'DISPATCHED', req.user));
  }
}
