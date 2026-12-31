import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ok } from '../common/api-response';
import { CustomerPortalGuard } from '../portal/customer-portal.guard';
import { ErpConnectorsService } from './erp-connectors.service';
import {
  ErpCancelOrderDto,
  ErpCreateOrderDto,
  ErpCreateReceivingOrderDto,
  ErpCreateReturnOrderDto,
  ErpCreateSkuDto,
  ErpUploadPlatformLabelDto,
} from './dto/erp-connectors.dto';

type OpenErpReq = { user: { sub: string; customerId: string; email?: string; role?: string } };

/**
 * P0-3: Standard Cross-Border Overseas Warehouse Open ERP Gateway (/api/v1/open/erp/*).
 * Compatible with mainstream Chinese cross-border ERPs (Dianxiaomi / Lingxing / Mabang / Miaoshou)
 * custom overseas warehouse protocol templates.
 *
 * Strictly tenant-isolated via CustomerPortalGuard (accepts `X-API-Key: ck_cust_*` or CUSTOMER JWT).
 */
@Controller('open/erp')
@UseGuards(CustomerPortalGuard)
export class OpenErpController {
  constructor(private readonly svc: ErpConnectorsService) {}

  @Get('shipping-methods')
  async getShippingMethods(@Req() req: OpenErpReq) {
    return ok(await this.svc.erpGetShippingMethods(req.user.customerId));
  }

  @Post('skus')
  async createSku(@Req() req: OpenErpReq, @Body() body: ErpCreateSkuDto) {
    return ok(await this.svc.erpCreateSku(req.user.customerId, body, { sub: req.user.sub }));
  }

  @Get('inventory')
  async getInventory(
    @Req() req: OpenErpReq,
    @Query('warehouseCode') warehouseCode?: string,
    @Query('sku') sku?: string,
    @Query('platform') platform?: string,
  ) {
    return ok(
      await this.svc.erpGetInventory(req.user.customerId, { warehouseCode, sku, platform }),
    );
  }

  @Post('orders')
  async createOrder(@Req() req: OpenErpReq, @Body() body: ErpCreateOrderDto) {
    return ok(await this.svc.erpCreateOrder(req.user.customerId, body, { sub: req.user.sub }));
  }

  @Get('orders/:refOrId')
  async getOrder(@Req() req: OpenErpReq, @Param('refOrId') refOrId: string) {
    return ok(await this.svc.erpGetOrder(req.user.customerId, refOrId));
  }

  @Post('orders/:refOrId/platform-label')
  async uploadPlatformLabel(
    @Req() req: OpenErpReq,
    @Param('refOrId') refOrId: string,
    @Body() body: ErpUploadPlatformLabelDto,
  ) {
    return ok(
      await this.svc.erpUploadPlatformLabel(req.user.customerId, refOrId, body, { sub: req.user.sub }),
    );
  }

  @Post('orders/:refOrId/cancel')
  async cancelOrder(
    @Req() req: OpenErpReq,
    @Param('refOrId') refOrId: string,
    @Body() _body?: ErpCancelOrderDto,
  ) {
    void _body;
    return ok(await this.svc.erpCancelOrder(req.user.customerId, refOrId));
  }

  @Post('receiving-orders')
  async createReceivingOrder(@Req() req: OpenErpReq, @Body() body: ErpCreateReceivingOrderDto) {
    return ok(await this.svc.erpCreateReceivingOrder(req.user.customerId, body, { sub: req.user.sub }));
  }

  @Post('returns')
  async createReturnOrder(@Req() req: OpenErpReq, @Body() body: ErpCreateReturnOrderDto) {
    return ok(await this.svc.erpCreateReturnOrder(req.user.customerId, body, { sub: req.user.sub }));
  }
}
