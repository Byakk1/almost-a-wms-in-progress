import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { InterceptsService } from './intercepts.service';
import {
  CancelInterceptDto,
  CompleteInterceptDto,
  CreateInterceptDto,
  NotifyLogisticsInterceptDto,
} from './dto/intercept.dto';
import type { Actor } from '../users/users.service';

@Controller('intercepts')
export class InterceptsController {
  constructor(private readonly svc: InterceptsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.list({ status, q, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateInterceptDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post(':id/logistics-notify')
  async notifyLogistics(
    @Param('id') id: string,
    @Body() body: NotifyLogisticsInterceptDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.notifyLogistics(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/hold')
  async markHolding(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.markHolding(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/complete')
  async complete(
    @Param('id') id: string,
    @Body() body: CompleteInterceptDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.complete(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/fail')
  async fail(
    @Param('id') id: string,
    @Body() body: CancelInterceptDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.fail(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/cancel')
  async cancel(
    @Param('id') id: string,
    @Body() body: CancelInterceptDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.cancel(id, body ?? {}, req.user));
  }
}
