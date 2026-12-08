import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { ReplenishmentService } from './replenishment.service';
import { ExecuteReplenishmentDto, ScanReplenishmentDto } from './dto/replenishment.dto';
import type { Actor } from '../users/users.service';

@Controller('replenishment')
export class ReplenishmentController {
  constructor(private readonly svc: ReplenishmentService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
  ) {
    const res = await this.svc.list({ page, pageSize, status });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('scan-generate')
  async scanGenerate(@Body() body: ScanReplenishmentDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.scanAndGenerate(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/execute')
  async execute(
    @Param('id') id: string,
    @Body() body: ExecuteReplenishmentDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.execute(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancel(id, req.user));
  }
}
