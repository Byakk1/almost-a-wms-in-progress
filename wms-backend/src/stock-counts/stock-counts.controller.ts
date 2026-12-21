import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import { StockCountsService } from './stock-counts.service';
import {
  ApproveStockCountDto,
  CreateStockCountDto,
  PdaBlindCountDto,
  RequestRecountDto,
  SubmitCountBatchDto,
} from './dto/stock-count.dto';

@Controller('stock-counts')
export class StockCountsController {
  constructor(private readonly svc: StockCountsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('warehouseId') warehouseId?: string,
  ) {
    const res = await this.svc.list({ page, pageSize, status, type, warehouseId });
    return ok(res.data, res.pagination);
  }

  // Declared before :id so 'ira-summary' is never treated as a record ID.
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('ira-summary')
  async iraSummary(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.iraSummary(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get(':id')
  async detail(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.detail(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get(':id/accuracy')
  async accuracy(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.accuracy(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post()
  async create(@Body() body: CreateStockCountDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/start')
  async start(@Param('id') id: string) {
    return ok(await this.svc.start(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/count')
  async submitCounts(
    @Param('id') id: string,
    @Body() body: SubmitCountBatchDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.submitCounts(id, body, req.user));
  }

  // PRD-309: Offline-safe PDA blind count by (countNo|id, locationCode, sku) — never exposes snapshotQty
  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/pda-blind-count')
  async submitPdaBlindCount(
    @Param('id') id: string,
    @Body() body: PdaBlindCountDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.submitPdaBlindCount(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/submit-review')
  async submitForReview(@Param('id') id: string) {
    return ok(await this.svc.submitForReview(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/request-recount')
  async requestRecount(@Param('id') id: string, @Body() body: RequestRecountDto) {
    return ok(await this.svc.requestRecount(id, body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/approve')
  async approve(
    @Param('id') id: string,
    @Body() body: ApproveStockCountDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.approve(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post(':id/cancel')
  async cancel(@Param('id') id: string) {
    return ok(await this.svc.cancel(id));
  }
}
