import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import {
  CreateReturnOrderDto,
  InspectReturnDto,
  ReceiveReturnDto,
} from './dto/return-order.dto';
import { ReturnsService } from './returns.service';

@RequireModule('returnsVas')
@Controller('returns')
export class ReturnsController {
  constructor(private readonly svc: ReturnsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
    @Query('customerId') customerId?: string,
  ) {
    const res = await this.svc.list({ page, pageSize, status, keyword, customerId });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateReturnOrderDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/receive')
  async receive(
    @Param('id') id: string,
    @Body() body: ReceiveReturnDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.receive(id, body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/inspect')
  async inspect(
    @Param('id') id: string,
    @Body() body: InspectReturnDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.inspect(id, body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/complete')
  async complete(
    @Param('id') id: string,
    @Body() body: InspectReturnDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.complete(id, body, { sub: req.user?.sub, email: req.user?.email }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancel(id, { sub: req.user?.sub, email: req.user?.email }));
  }
}
