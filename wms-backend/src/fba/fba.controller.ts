import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { FbaConfigService } from './fba-config.service';
import { FbaOrdersService } from './fba-orders.service';
import { FbaTransfersService } from './fba-transfers.service';
import {
  CreateFbaCartonDto,
  CreateFbaChargeDto,
  CreateFbaOrderDto,
  CreateFbaProductDto,
  CreateFbaTransferDto,
  DispatchFbaOrderDto,
  FbaTransferDispatchDto,
  FbaTransferExceptionDto,
  FbaTransferPackLabelDto,
  FbaTransferReceiveDto,
  PickFbaOrderDto,
  RemeasureFbaCartonDto,
  ResolveFbaTransferExceptionDto,
  UpdateFbaProductDto,
  UpsertFbaFeeRuleDto,
  UpsertFcAddressDto,
  VerifyFbaLabelsDto,
} from './dto/fba.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@RequireModule('fbaTransit')
@Controller('fba')
export class FbaController {
  constructor(
    private readonly configSvc: FbaConfigService,
    private readonly ordersSvc: FbaOrdersService,
    private readonly transfersSvc: FbaTransfersService,
  ) {}

  // ─── FC Addresses (M5.3) ────────────────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('fc-addresses')
  async listFcAddresses(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.configSvc.listFcAddresses(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('fc-addresses')
  async upsertFcAddress(@Body() body: UpsertFcAddressDto, @Req() req: { user: Actor }) {
    return ok(await this.configSvc.upsertFcAddress(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('fc-addresses/:id')
  async deleteFcAddress(@Param('id') id: string) {
    return ok(await this.configSvc.deleteFcAddress(id));
  }

  // ─── FBA Logistics Products (M5.3) ──────────────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('logistics-products')
  async listProducts(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.configSvc.listProducts(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('logistics-products')
  async createProduct(@Body() body: CreateFbaProductDto, @Req() req: { user: Actor }) {
    return ok(await this.configSvc.createProduct(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('logistics-products/:id')
  async updateProduct(
    @Param('id') id: string,
    @Body() body: UpdateFbaProductDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.configSvc.updateProduct(id, body, req.user));
  }

  // ─── FBA Fee Rules & Manual Charges (M5.4) ──────────────────────────
  @Roles(...STAFF_ROLES)
  @Get('fee-rules')
  async listFeeRules(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.configSvc.listFeeRules(includeInactive === 'true'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Post('fee-rules')
  async upsertFeeRule(@Body() body: UpsertFbaFeeRuleDto, @Req() req: { user: Actor }) {
    return ok(await this.configSvc.upsertFeeRule(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('charges')
  async listCharges(
    @Query('customerId') customerId?: string,
    @Query('fbaOrderId') fbaOrderId?: string,
    @Query('fbaTransferId') fbaTransferId?: string,
  ) {
    return ok(await this.configSvc.listCharges({ customerId, fbaOrderId, fbaTransferId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Post('charges')
  async createCharge(@Body() body: CreateFbaChargeDto, @Req() req: { user: Actor }) {
    return ok(await this.configSvc.createCharge(body, req.user));
  }

  // ─── FBA Orders & Cartons (M5.1 + S12/S13/S15) ──────────────────────
  @Roles(...STAFF_ROLES)
  @Get('orders')
  async listOrders(
    @Query('status') status?: string,
    @Query('pickingOnly') pickingOnly?: string,
    @Query('q') q?: string,
  ) {
    return ok(await this.ordersSvc.list({ status, pickingOnly: pickingOnly === 'true', q }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('orders')
  async createOrder(@Body() body: CreateFbaOrderDto, @Req() req: { user: Actor }) {
    return ok(await this.ordersSvc.create(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('orders/:id')
  async getOrder(@Param('id') id: string) {
    return ok(await this.ordersSvc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/allocate')
  async allocateOrder(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.ordersSvc.allocate(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/pick')
  async pickOrder(
    @Param('id') id: string,
    @Body() body: PickFbaOrderDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.ordersSvc.pick(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/cartons')
  async addCarton(
    @Param('id') id: string,
    @Body() body: CreateFbaCartonDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.ordersSvc.addCarton(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put('cartons/:cartonNo/remeasure')
  async remeasureCarton(
    @Param('cartonNo') cartonNo: string,
    @Body() body: RemeasureFbaCartonDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.ordersSvc.remeasureCarton(cartonNo, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/verify-labels')
  async verifyLabels(
    @Param('id') id: string,
    @Body() body: VerifyFbaLabelsDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.ordersSvc.verifyLabels(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/dispatch')
  async dispatchOrder(
    @Param('id') id: string,
    @Body() body: DispatchFbaOrderDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.ordersSvc.dispatch(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('orders/:id/cancel')
  async cancelOrder(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.ordersSvc.cancel(id, req.user));
  }

  // ─── FBA Transfers & Exceptions (M5.2 + S13/S14/S15) ────────────────
  @Roles(...STAFF_ROLES)
  @Get('transfers/exceptions')
  async listTransferExceptions(@Query('status') status?: string) {
    return ok(await this.transfersSvc.listExceptions(status));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('transfers/exceptions/:exId/resolve')
  async resolveTransferException(
    @Param('exId') exId: string,
    @Body() body: ResolveFbaTransferExceptionDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.resolveException(exId, body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('transfers')
  async listTransfers(@Query('status') status?: string, @Query('q') q?: string) {
    return ok(await this.transfersSvc.list({ status, q }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('transfers')
  async createTransfer(@Body() body: CreateFbaTransferDto, @Req() req: { user: Actor }) {
    return ok(await this.transfersSvc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/first-mile-receive')
  async firstMileReceive(
    @Param('id') id: string,
    @Body() body: FbaTransferReceiveDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.firstMileReceive(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/pack-label')
  async packAndLabel(
    @Param('id') id: string,
    @Body() body: FbaTransferPackLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.packAndLabel(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/first-mile-dispatch')
  async firstMileDispatch(
    @Param('id') id: string,
    @Body() body: FbaTransferDispatchDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.firstMileDispatch(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/last-mile-receive')
  async lastMileReceive(
    @Param('id') id: string,
    @Body() body: FbaTransferReceiveDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.lastMileReceive(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/last-mile-dispatch')
  async lastMileDispatch(
    @Param('id') id: string,
    @Body() body: FbaTransferDispatchDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.lastMileDispatch(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('transfers/:id/complete')
  async completeTransfer(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.transfersSvc.complete(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('transfers/:id/exception')
  async flagException(
    @Param('id') id: string,
    @Body() body: FbaTransferExceptionDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.transfersSvc.flagException(id, body, req.user));
  }
}
