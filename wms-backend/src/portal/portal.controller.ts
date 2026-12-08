import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ok } from '../common/api-response';
import { CustomerPortalGuard } from './customer-portal.guard';
import { PortalService } from './portal.service';

type PortalReq = { user: { sub: string; customerId: string } };

/**
 * P2-01: Read-only multi-tenant Customer Portal.
 * Strictly guarded by CustomerPortalGuard (requires role=CUSTOMER + non-null customerId).
 * Never shares routes with internal staff controllers.
 */
@Controller('portal')
@UseGuards(CustomerPortalGuard)
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get('summary')
  async summary(@Req() req: PortalReq) {
    return ok(await this.portal.summary(req.user.customerId));
  }

  @Get('inventory')
  async inventory(
    @Req() req: PortalReq,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('sku') sku?: string,
  ) {
    const res = await this.portal.listInventory(req.user.customerId, { page, pageSize, sku });
    return ok(res.data, res.pagination);
  }

  @Get('orders')
  async orders(
    @Req() req: PortalReq,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
    @Query('keyword') keyword?: string,
  ) {
    const res = await this.portal.listOrders(req.user.customerId, { page, pageSize, status, keyword });
    return ok(res.data, res.pagination);
  }

  @Get('orders/:id')
  async getOrder(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.portal.getOrder(req.user.customerId, id));
  }

  @Get('bills')
  async bills(
    @Req() req: PortalReq,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('period') period?: string,
    @Query('status') status?: string,
  ) {
    const res = await this.portal.listBills(req.user.customerId, { page, pageSize, period, status });
    return ok(res.data, res.pagination);
  }

  @Get('bills/:id')
  async getBill(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.portal.getBill(req.user.customerId, id));
  }

  @Get('returns')
  async returns(
    @Req() req: PortalReq,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
  ) {
    const res = await this.portal.listReturns(req.user.customerId, { page, pageSize, status });
    return ok(res.data, res.pagination);
  }
}
