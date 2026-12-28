import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { OutboundOrdersService } from './outbound-orders.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateOutboundOrderDto } from './dto/create-outbound-order.dto';
import { BulkImportOutboundDto } from './dto/bulk-import-outbound.dto';
import { PickOutboundItemDto } from './dto/pick-outbound-item.dto';
import { PackOutboundItemDto } from './dto/pack-outbound-item.dto';
import { CompletePackingDto } from './dto/complete-packing.dto';
import { ShipOutboundDto } from './dto/ship-outbound.dto';
import { ResolveExceptionDto } from './dto/resolve-exception.dto';
import { MarkExceptionDto } from './dto/mark-exception.dto';
import { OverridePricingHoldDto } from './dto/override-pricing-hold.dto';
import {
  AssignPlatformBatchDto,
  BatchSignoutDto,
  BatchUpdateWeightDto,
  PackBySkuScanDto,
  UpdateOrderWeightDto,
  UploadOrderLabelDto,
} from './dto/phase1-outbound.dto';
import {
  MergeOutboundOrdersDto,
  SimulateCartonizationDto,
  SplitOutboundOrderDto,
} from './dto/split-merge-cartonization.dto';
import { OutboundSplitMergeService } from './outbound-split-merge.service';
import { CartonizationService } from './cartonization.service';
import type { Actor } from '../users/users.service';

@Controller()
export class OutboundOrdersController {
  constructor(
    private readonly svc: OutboundOrdersService,
    private readonly splitMergeSvc: OutboundSplitMergeService,
    private readonly cartonizationSvc: CartonizationService,
  ) {}

  // ─── List ───────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders')
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('channel') channel?: string,
    @Query('trackingNo') trackingNo?: string,
    @Query('platformChannel') platformChannel?: string,
    @Query('slaUrgentHours') slaUrgentHours?: number,
  ) {
    const result = await this.svc.list({
      page, pageSize, status, channel, trackingNo, platformChannel, slaUrgentHours,
    });
    return ok(result.data, result.pagination);
  }

  // ─── Carriers (承运商列表 — names only) ─────────────────────────────
  // Declared before outbound-orders/:id so "carriers" is not captured as an id.

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/carriers')
  async carriers() {
    return ok(await this.svc.listCarriers());
  }

  // ─── Phase 1 static routes (MUST stay above outbound-orders/:id) ────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/batch-weight')
  async batchWeight(@Body() body: BatchUpdateWeightDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.batchUpdateWeight(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/batch-signout')
  async batchSignout(@Body() body: BatchSignoutDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.batchSignout(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get('outbound-orders/pack-by-sku/queue')
  async packBySkuQueue(@Query('sku') sku?: string) {
    return ok(await this.svc.packBySkuQueue(sku));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/pack-by-sku/scan')
  async packBySkuScan(@Body() body: PackBySkuScanDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.packBySkuScan(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/platform-batches')
  async listPlatformBatches() {
    return ok(await this.svc.listPlatformBatches());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/platform-batch')
  async assignPlatformBatch(@Body() body: AssignPlatformBatchDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.assignPlatformBatch(body, req.user));
  }

  // ─── PRD-406: Smart Order Merge & 3D Cartonization (static routes ABOVE :id) ──

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/merge-candidates')
  async mergeCandidates(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.splitMergeSvc.findMergeCandidates(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/merge')
  async mergeOrders(@Body() body: MergeOutboundOrdersDto, @Req() req: { user: Actor }) {
    return ok(await this.splitMergeSvc.mergeOrders(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/cartonization/simulate')
  async simulateCartonization(@Body() body: SimulateCartonizationDto) {
    return ok(await this.cartonizationSvc.simulate(body));
  }

  // ─── Detail ─────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/:id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/:id/split')
  async splitOrder(
    @Param('id') id: string,
    @Body() body: SplitOutboundOrderDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.splitMergeSvc.splitOrder(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/:id/cartonization')
  async orderCartonization(@Param('id') id: string) {
    return ok(await this.cartonizationSvc.recommendForOrder(id));
  }

  // ─── Create (建单) ──────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('outbound-orders')
  async create(@Body() body: CreateOutboundOrderDto) {
    return ok(await this.svc.create(body));
  }

  // ─── Bulk import (JSON 批量导入) ────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/bulk-import')
  async bulkImport(@Body() body: BulkImportOutboundDto) {
    return ok(await this.svc.bulkCreate(body.orders));
  }

  // ─── Action: 库存分配 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/allocate')
  async allocate(@Param('id') id: string) {
    return ok(await this.svc.allocate(id));
  }

  // ─── Action: P0-1 欠费/核价挂起释放并分配 ─────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Post('outbound-orders/:id/release-hold')
  async releaseFundsHold(@Param('id') id: string) {
    return ok(await this.svc.releaseFundsHold(id));
  }

  // ─── Action: PRD-301 财务/超管人工核定预冻结额特批放行 ────────────────

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('outbound-orders/:id/override-pricing-hold')
  async overridePricingHold(
    @Param('id') id: string,
    @Body() body: OverridePricingHoldDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.overridePricingHold(id, body, req.user));
  }

  // ─── Action: 开始拣货 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/start-picking')
  async startPicking(@Param('id') id: string) {
    return ok(await this.svc.startPicking(id));
  }

  // ─── Action: 拣货登记 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/pick')
  async pick(@Param('id') id: string, @Body() body: PickOutboundItemDto) {
    return ok(await this.svc.pick(id, body));
  }

  // ─── Action: 拣货完成 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/complete-picking')
  async completePicking(@Param('id') id: string) {
    return ok(await this.svc.completePicking(id));
  }

  // ─── Action: 开始打包 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/start-packing')
  async startPacking(@Param('id') id: string) {
    return ok(await this.svc.startPacking(id));
  }

  // ─── Action: 打包扫码 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/pack')
  async pack(
    @Param('id') id: string,
    @Body() body: PackOutboundItemDto,
  ) {
    return ok(await this.svc.pack(id, body));
  }

  // ─── Action: 打包完成 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/complete-packing')
  async completePacking(@Param('id') id: string, @Body() body: CompletePackingDto) {
    return ok(await this.svc.completePacking(id, body));
  }

  // ─── Action: 签出发货 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-orders/:id/ship')
  async ship(@Param('id') id: string, @Body() body: ShipOutboundDto) {
    return ok(await this.svc.ship(id, body ?? {}));
  }

  // ─── Action: 物流确认 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('outbound-orders/:id/sign')
  async sign(@Param('id') id: string) {
    return ok(await this.svc.sign(id));
  }

  // ─── Action: 标记异常 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/:id/exception')
  async markException(
    @Param('id') id: string,
    @Body() body: MarkExceptionDto,
  ) {
    return ok(await this.svc.markException(id, body));
  }

  // ─── Action: 取消订单 ───────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('outbound-orders/:id/cancel')
  async cancel(@Param('id') id: string) {
    return ok(await this.svc.cancel(id));
  }

  // ─── Phase 1 per-order actions: Weight & Label Upload ───────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Put('outbound-orders/:id/weight')
  async updateWeight(
    @Param('id') id: string,
    @Body() body: UpdateOrderWeightDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateWeight(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-orders/:id/labels')
  async listLabels(@Param('id') id: string) {
    return ok(await this.svc.listLabels(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('outbound-orders/:id/labels')
  async uploadLabel(
    @Param('id') id: string,
    @Body() body: UploadOrderLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.uploadLabel(id, body, req.user));
  }

  // ─── Queries ────────────────────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get('picking-lists')
  async pickingLists() {
    return ok(await this.svc.pickingLists());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('outbound-exceptions')
  async exceptions() {
    return ok(await this.svc.exceptions());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('outbound-exceptions/:id/resolve')
  async resolveException(
    @Param('id') id: string,
    @Body() body: ResolveExceptionDto,
    @Req() req: { user: Actor },
  ) {
    // CANCEL is narrowed to admins inside the service; OPERATOR may only RETRY.
    return ok(await this.svc.resolveException(id, body, req.user));
  }
}