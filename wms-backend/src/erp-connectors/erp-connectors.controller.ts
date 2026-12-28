import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import { ErpConnectorsService } from './erp-connectors.service';
import {
  CreateChannelSkuMappingDto,
  CreateErpAppDto,
  ResolveSkuMappingsDto,
  UpdateErpAppDto,
} from './dto/erp-connectors.dto';

@Controller('erp-connectors')
export class ErpConnectorsController {
  constructor(private readonly svc: ErpConnectorsService) {}

  // ─── PRD-313: Connector SDK Catalog, Test Connection & Channel Sync ────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('sdk/catalog')
  async listSdkCatalog() {
    return ok(this.svc.listSdkCatalog());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('apps/:id/test-connection')
  async testAppConnection(@Param('id') id: string) {
    return ok(await this.svc.testSdkAppConnection(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('apps/:id/sync-channel')
  async syncChannel(
    @Param('id') id: string,
    @Body() body: { previewOnly?: boolean; persist?: boolean },
    @Req() req: { user: Actor },
  ) {
    return ok(
      await this.svc.syncSdkChannelOrders(id, req.user, {
        previewOnly: body?.previewOnly,
        persist: body?.persist,
      }),
    );
  }

  // ─── ErpIntegrationApp Management ──────────────────────────────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Get('apps')
  async listApps(@Query('customerId') customerId?: string, @Query('platform') platform?: string) {
    return ok(await this.svc.listApps({ customerId, platform }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('apps')
  async createApp(@Body() body: CreateErpAppDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createApp(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('apps/:id')
  async updateApp(
    @Param('id') id: string,
    @Body() body: UpdateErpAppDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateApp(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('apps/:id')
  async deleteApp(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deleteApp(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('apps/:id/pull-orders')
  async pullOrders(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.pullOrdersForApp(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('apps/:id/push-inventory')
  async pushInventory(
    @Param('id') id: string,
    @Body() body: { fullSync?: boolean },
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.pushInventoryForApp(id, { fullSync: Boolean(body?.fullSync), actor: req.user }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('orders/:orderId/push-fulfillment')
  async pushChannelFulfillment(@Param('orderId') orderId: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.pushShopifyFulfillment(orderId, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('shopify/orders/:orderId/push-fulfillment')
  async pushFulfillment(@Param('orderId') orderId: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.pushShopifyFulfillment(orderId, req.user));
  }

  // ─── ChannelSkuMapping Management & Bundle Split Preview ───────────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('sku-mappings')
  async listSkuMappings(
    @Query('customerId') customerId?: string,
    @Query('platform') platform?: string,
    @Query('externalSkuCode') externalSkuCode?: string,
  ) {
    return ok(await this.svc.listSkuMappings({ customerId, platform, externalSkuCode }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('sku-mappings')
  async createSkuMapping(@Body() body: CreateChannelSkuMappingDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createSkuMapping(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Delete('sku-mappings/:id')
  async deleteSkuMapping(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deleteSkuMapping(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('sku-mappings/resolve')
  async previewResolve(@Body() body: ResolveSkuMappingsDto) {
    return ok(await this.svc.previewResolve(body));
  }

  // ─── PRD-405: Inbound Webhook Dead-Letter Queue (DLQ) & Replay ─────────

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Get('inbound-webhooks')
  async listInboundWebhooks(
    @Query('provider') provider?: string,
    @Query('status') status?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return await this.svc.listInboundWebhookLogs({
      provider,
      status,
      warehouseId,
      page: page ? Number(page) : undefined,
      pageSize: pageSize ? Number(pageSize) : undefined,
    });
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('inbound-webhooks/:id/replay')
  async replayInboundWebhook(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.replayInboundWebhookLog(id, req.user));
  }
}
