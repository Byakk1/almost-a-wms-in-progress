import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { CarriersService } from './carriers.service';
import {
  AutoRateShopDto,
  BuyLabelDto,
  CreateCarrierAccountDto,
  GenerateLabelDto,
  ImportFuelActualsDto,
  RateShopDto,
  TrackingWebhookDto,
  UpdateCarrierAccountDto,
  VoidLabelDto,
} from './dto/carriers.dto';
import type { Actor } from '../users/users.service';

@Controller('carriers')
export class CarriersController {
  constructor(private readonly svc: CarriersService) {}

  // ─── PRD-313: Connector SDK Regional Carrier Catalog & Connection Test ─

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE')
  @Get('sdk/catalog')
  async listSdkCatalog() {
    return ok(this.svc.listSdkCarrierCatalog());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('accounts/:id/test-connection')
  async testAccountConnection(@Param('id') id: string) {
    return ok(await this.svc.testAccountConnection(id));
  }

  // ─── P0-2: CarrierAccount Pool Management ──────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE')
  @Get('accounts')
  async listAccounts(
    @Query('adapterType') adapterType?: string,
    @Query('ownerType') ownerType?: string,
    @Query('customerId') customerId?: string,
    @Query('includeInactive') includeInactive?: string,
  ) {
    return ok(
      await this.svc.listAccounts({
        adapterType,
        ownerType,
        customerId,
        includeInactive: includeInactive === 'true',
      }),
    );
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('accounts')
  async createAccount(@Body() body: CreateCarrierAccountDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createAccount(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('accounts/:id')
  async updateAccount(
    @Param('id') id: string,
    @Body() body: UpdateCarrierAccountDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateAccount(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('accounts/:id')
  async deleteAccount(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deleteAccount(id, req.user));
  }

  // ─── P0-2: Rate-Shop, BuyLabel & VoidLabel ─────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/rate-shop')
  async rateShop(@Param('id') id: string, @Body() body: RateShopDto) {
    return ok(await this.svc.rateShop(id, body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/auto-rate-shop')
  async autoRateShop(
    @Param('id') id: string,
    @Body() body: AutoRateShopDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.autoRateShop(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/buy-label')
  async buyLabel(
    @Param('id') id: string,
    @Body() body: BuyLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.buyLabel(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/label')
  async generateLabel(
    @Param('id') id: string,
    @Body() body: GenerateLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.generateLabel(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('labels/:labelId/void')
  async voidLabel(
    @Param('labelId') labelId: string,
    @Body() body: VoidLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.voidLabel(labelId, body, req.user));
  }

  // ─── Tracking, Fuel Import & Issue Sync ────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('tracking-webhook')
  async trackingWebhook(@Body() body: TrackingWebhookDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.ingestTrackingEvent(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('fuel-import')
  async importFuel(@Body() body: ImportFuelActualsDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.importFuelActuals(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('sync-issues')
  async syncIssues(@Req() req: { user: Actor }) {
    return ok(await this.svc.syncCarrierIssues(req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('webhooks/easypost/replay')
  async replayEasyPostWebhook(
    @Body() body: Record<string, unknown>,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.replayEasyPostTrackingWebhook(body as any, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('scan-forms')
  async createScanForm(
    @Body() body: { carrierAccountId?: string; orderIds?: string[]; trackingNos?: string[] },
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.createScanForm(body, req.user));
  }
}
