import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { PutawayTasksService } from './putaway-tasks.service';
import { Roles } from '../common/decorators/roles.decorator';
import { PutawayDto, ReservePutawayBinDto, ResolvePutawayDiffDto } from './dto/putaway.dto';
import type { Actor } from '../users/users.service';

@Controller('putaway-tasks')
export class PutawayTasksController {
  constructor(private readonly putawayTasksService: PutawayTasksService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED',
  ) {
    const result = await this.putawayTasksService.list({ page, pageSize, status });
    return ok(result.data, result.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('diffs')
  async listDiffs(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
  ) {
    const result = await this.putawayTasksService.listDiffs({ page, pageSize, status, keyword });
    return ok(result.data, result.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('diffs/:id/resolve')
  async resolveDiff(
    @Param('id') id: string,
    @Body() body: ResolvePutawayDiffDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.putawayTasksService.resolveDiff(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/reserve')
  async reserveBin(
    @Param('id') id: string,
    @Body() body: ReservePutawayBinDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.putawayTasksService.reserveBin(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/release-reservation')
  async releaseReservation(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.putawayTasksService.releaseReservation(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put(':id/putaway')
  async putaway(
    @Param('id') id: string,
    @Body() body: PutawayDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.putawayTasksService.putaway(id, body, req.user));
  }
}