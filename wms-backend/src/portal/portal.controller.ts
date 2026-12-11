import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ok } from '../common/api-response';
import { CustomerPortalGuard } from './customer-portal.guard';
import { PortalService } from './portal.service';
import { UnclaimedService } from '../unclaimed/unclaimed.service';
import { PortalClaimRequestDto } from '../unclaimed/dto/unclaimed.dto';
import { ReceivablesService } from '../finance-ops/receivables.service';
import { AnnouncementsService } from '../org-system/announcements.service';
import { PortalCreditAppDto, PortalPaymentNoticeDto } from '../finance-ops/dto/finance-ops.dto';

type PortalReq = { user: { sub: string; customerId: string; email?: string; role?: string } };

/**
 * P2-01 + Phase 2: Multi-tenant Customer Portal.
 * Strictly guarded by CustomerPortalGuard (requires role=CUSTOMER + non-null customerId).
 * Never shares routes with internal staff controllers.
 */
@Controller('portal')
@UseGuards(CustomerPortalGuard)
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly unclaimed: UnclaimedService,
    private readonly receivables: ReceivablesService,
    private readonly announcements: AnnouncementsService,
  ) {}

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

  /** Phase 2: Privacy-safe exact tracking lookup for unclaimed parcels (no cross-tenant list). */
  @Get('unclaimed/lookup')
  async lookupUnclaimed(@Req() req: PortalReq, @Query('trackingNo') trackingNo: string) {
    return ok(await this.unclaimed.portalLookupByTracking(trackingNo, req.user.customerId));
  }

  @Get('unclaimed/my-claims')
  async myUnclaimedClaims(@Req() req: PortalReq) {
    return ok(await this.unclaimed.portalListMyClaims(req.user.customerId));
  }

  @Post('unclaimed/:id/claim')
  async requestUnclaimedClaim(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Body() body: PortalClaimRequestDto,
  ) {
    return ok(
      await this.unclaimed.portalRequestClaim(id, req.user.customerId, body, {
        sub: req.user.sub,
        email: req.user.email ?? '',
        role: 'CUSTOMER',
        warehouseId: null,
      }),
    );
  }

  // ─── Phase 4: Interactive Self-Service Portal Endpoints ──────────────

  @Get('announcements')
  async portalAnnouncements(@Req() req: PortalReq) {
    return ok(await this.announcements.feedForUser(req.user.sub, 'PORTAL'));
  }

  @Post('announcements/:id/read')
  async markAnnouncementRead(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.announcements.markRead(id, req.user.sub));
  }

  @Get('products')
  async portalProducts(@Req() req: PortalReq) {
    return ok(await this.portal.listProducts(req.user.customerId));
  }

  @Get('warehouses')
  async portalWarehouses() {
    return ok(await this.portal.listWarehouses());
  }

  @Get('transactions')
  async portalTransactions(@Req() req: PortalReq) {
    return ok(await this.portal.listTransactions(req.user.customerId));
  }

  @Post('receiving-orders')
  async createReceivingOrder(
    @Req() req: PortalReq,
    @Body()
    body: {
      warehouseId: string;
      trackingNo?: string;
      storageType?: string;
      items: Array<{ productId: string; expectedQty: number }>;
    },
  ) {
    return ok(await this.portal.createReceivingOrder(req.user.customerId, body));
  }

  @Post('outbound-orders')
  async createOutboundOrder(
    @Req() req: PortalReq,
    @Body()
    body: {
      warehouseId: string;
      customerRef?: string;
      carrier?: string;
      trackingNo?: string;
      recipientName: string;
      recipientPhone?: string;
      recipientCountry?: string;
      recipientProvince?: string;
      recipientCity?: string;
      recipientZip?: string;
      recipientAddress1?: string;
      remark?: string;
      items: Array<{ productId: string; requiredQty: number }>;
    },
  ) {
    return ok(await this.portal.createOutboundOrder(req.user.customerId, body));
  }

  @Post('outbound-orders/:id/labels')
  async uploadOrderLabel(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Body() body: { fileName: string; format?: string; contentBase64: string; carrier?: string; trackingNo?: string },
  ) {
    return ok(await this.portal.uploadOrderLabel(req.user.customerId, id, body, req.user.sub));
  }

  @Get('payment-notices')
  async myPaymentNotices(@Req() req: PortalReq) {
    return ok(await this.receivables.listPaymentNotices({ customerId: req.user.customerId }));
  }

  @Post('payment-notices')
  async submitPaymentNotice(@Req() req: PortalReq, @Body() dto: PortalPaymentNoticeDto) {
    return ok(
      await this.receivables.createPaymentNotice(
        { ...dto, customerId: req.user.customerId },
        req.user.sub,
      ),
    );
  }

  @Get('credit-applications')
  async myCreditApplications(@Req() req: PortalReq) {
    return ok(await this.receivables.listCreditApplications({ customerId: req.user.customerId }));
  }

  @Post('credit-applications')
  async submitCreditApplication(@Req() req: PortalReq, @Body() dto: PortalCreditAppDto) {
    return ok(
      await this.receivables.createCreditApplication(
        { ...dto, customerId: req.user.customerId },
        req.user.sub,
      ),
    );
  }
}
