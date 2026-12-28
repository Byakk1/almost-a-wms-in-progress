import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../common/api-response';
import { CustomerPortalGuard } from './customer-portal.guard';
import { PortalService } from './portal.service';
import { UnclaimedService } from '../unclaimed/unclaimed.service';
import { PortalClaimRequestDto } from '../unclaimed/dto/unclaimed.dto';
import { ReceivablesService } from '../finance-ops/receivables.service';
import { CreditNotesService } from '../finance-ops/credit-notes.service';
import { CreateBillDisputeDto } from '../finance-ops/dto/global-finance.dto';
import { AnnouncementsService } from '../org-system/announcements.service';
import { ExportsService } from '../exports/exports.service';
import { IntegrationsService } from '../integrations/integrations.service';
import { CreateWebhookDto } from '../integrations/dto/integrations.dto';
import { ErpConnectorsService } from '../erp-connectors/erp-connectors.service';
import {
  CreateChannelSkuMappingDto,
  CreateErpAppDto,
  ResolveSkuMappingsDto,
} from '../erp-connectors/dto/erp-connectors.dto';
import { VasService } from '../vas/vas.service';
import { CancelVasDto, CreateVasWorkOrderDto } from '../vas/dto/vas.dto';
import { EvidenceService } from '../evidence/evidence.service';
import { ListEvidenceQueryDto } from '../evidence/evidence.dto';
import { ReceivingDiscrepanciesService } from '../receiving-orders/receiving-discrepancies.service';
import {
  DecideDiscrepancyDto,
  ListDiscrepanciesQueryDto,
} from '../receiving-orders/dto/receiving-discrepancy.dto';
import { PortalCreditAppDto, PortalPaymentNoticeDto } from '../finance-ops/dto/finance-ops.dto';
import {
  PortalCreateExportJobDto,
  PortalCreateOutboundDto,
  PortalCreateReceivingDto,
  PortalUploadLabelDto,
} from './dto/portal.dto';

type PortalReq = { user: { sub: string; customerId: string; email?: string; role?: string } };

/**
 * P2-01 + Phase 2: Multi-tenant Customer Portal.
 * Strictly guarded by CustomerPortalGuard (requires role=CUSTOMER + non-null customerId).
 * Never shares routes with internal staff controllers.
 */
@RequireModule('billing', { blockReads: true })
@Controller('portal')
@UseGuards(CustomerPortalGuard)
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly unclaimed: UnclaimedService,
    private readonly receivables: ReceivablesService,
    private readonly announcements: AnnouncementsService,
    private readonly exportsSvc: ExportsService,
    private readonly integrations: IntegrationsService,
    private readonly erpConnectors: ErpConnectorsService,
    private readonly vasService: VasService,
    private readonly evidenceService: EvidenceService,
    private readonly receivingDiscrepancies: ReceivingDiscrepanciesService,
    private readonly creditNotes: CreditNotesService,
  ) {}

  private portalActor(req: PortalReq) {
    return {
      sub: req.user.sub,
      email: req.user.email ?? '',
      role: 'CUSTOMER' as const,
      warehouseId: null,
    };
  }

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
  async createReceivingOrder(@Req() req: PortalReq, @Body() body: PortalCreateReceivingDto) {
    return ok(await this.portal.createReceivingOrder(req.user.customerId, body));
  }

  @Post('outbound-orders')
  async createOutboundOrder(@Req() req: PortalReq, @Body() body: PortalCreateOutboundDto) {
    return ok(await this.portal.createOutboundOrder(req.user.customerId, body));
  }

  @Post('outbound-orders/:id/labels')
  async uploadOrderLabel(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Body() body: PortalUploadLabelDto,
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

  // ─── PRD-407: Customer Portal Invoice Disputes (Tenant-Isolated) ──────

  @Get('disputes')
  async myBillDisputes(@Req() req: PortalReq) {
    return ok(await this.creditNotes.listBillDisputes({ customerId: req.user.customerId }));
  }

  @Post('disputes')
  async submitBillDispute(@Req() req: PortalReq, @Body() dto: CreateBillDisputeDto) {
    return ok(
      await this.creditNotes.createBillDispute(dto, {
        portalCustomerId: req.user.customerId,
        operatorId: req.user.sub,
      }),
    );
  }

  // ─── Batch 2: Multi-Tenant Customer Self-Service Async Exports ────────

  @Post('exports/jobs')
  async createExportJob(@Req() req: PortalReq, @Body() dto: PortalCreateExportJobDto) {
    return ok(await this.exportsSvc.createJob(dto, this.portalActor(req)));
  }

  @Get('exports/jobs')
  async listExportJobs(@Req() req: PortalReq) {
    return ok(await this.exportsSvc.listJobs(this.portalActor(req)));
  }

  @Post('exports/jobs/:id/retry')
  async retryExportJob(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.exportsSvc.retryJob(id, this.portalActor(req)));
  }

  @Get('exports/jobs/:id/download')
  async downloadExportJob(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const result = await this.exportsSvc.getJobDownload(id, this.portalActor(req));
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(result.fileName)}"`);
    if (result.fileSizeBytes !== null && result.fileSizeBytes !== undefined) {
      res.setHeader('Content-Length', String(result.fileSizeBytes));
    }

    if (result.stream) {
      result.stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.destroy();
        }
      });
      result.stream.pipe(res);
      return;
    }

    res.send(result.legacyCsvContent ?? '');
  }

  // ─── P0-2: Multi-Tenant Customer Self-Service Webhooks & Outbox ───────

  @Get('webhooks')
  async listMyWebhooks(@Req() req: PortalReq) {
    return ok(await this.integrations.listWebhooks({ customerId: req.user.customerId }));
  }

  @Post('webhooks')
  async createMyWebhook(@Req() req: PortalReq, @Body() body: CreateWebhookDto) {
    return ok(
      await this.integrations.createWebhook(
        body,
        { sub: req.user.sub, email: req.user.email },
        req.user.customerId,
      ),
    );
  }

  @Delete('webhooks/:id')
  async deleteMyWebhook(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.integrations.deleteWebhook(id, { sub: req.user.sub }, req.user.customerId));
  }

  @Get('outbox')
  async listMyOutbox(
    @Req() req: PortalReq,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
  ) {
    const res = await this.integrations.listOutbox({
      page,
      pageSize,
      status,
      customerId: req.user.customerId,
    });
    return ok(res.data, res.pagination);
  }

  // ─── P0-3: Multi-Tenant Customer Self-Service ERP Apps & SKU Mappings ─

  @Get('erp-apps')
  async listMyErpApps(@Req() req: PortalReq) {
    return ok(await this.erpConnectors.listApps({ customerId: req.user.customerId }, { portalCustomerId: req.user.customerId }));
  }

  @Post('erp-apps')
  async createMyErpApp(@Req() req: PortalReq, @Body() body: CreateErpAppDto) {
    return ok(await this.erpConnectors.createApp(body, { sub: req.user.sub }, req.user.customerId));
  }

  @Delete('erp-apps/:id')
  async deleteMyErpApp(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.erpConnectors.deleteApp(id, { sub: req.user.sub }, req.user.customerId));
  }

  @Get('sku-mappings')
  async listMySkuMappings(
    @Req() req: PortalReq,
    @Query('platform') platform?: string,
    @Query('externalSkuCode') externalSkuCode?: string,
  ) {
    return ok(
      await this.erpConnectors.listSkuMappings({
        customerId: req.user.customerId,
        platform,
        externalSkuCode,
      }),
    );
  }

  @Post('sku-mappings')
  async createMySkuMapping(@Req() req: PortalReq, @Body() body: CreateChannelSkuMappingDto) {
    return ok(
      await this.erpConnectors.createSkuMapping(body, { sub: req.user.sub }, req.user.customerId),
    );
  }

  @Delete('sku-mappings/:id')
  async deleteMySkuMapping(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(
      await this.erpConnectors.deleteSkuMapping(id, { sub: req.user.sub }, req.user.customerId),
    );
  }

  @Post('sku-mappings/resolve')
  async resolveMySkuMappings(@Req() req: PortalReq, @Body() body: ResolveSkuMappingsDto) {
    return ok(await this.erpConnectors.previewResolve(body, req.user.customerId));
  }

  // ─── P1-1: Multi-Tenant Customer Self-Service VAS Work Orders ────────

  @Get('vas-orders')
  async listMyVasOrders(
    @Req() req: PortalReq,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.vasService.list(
      {
        customerId: req.user.customerId,
        status,
        page,
        pageSize,
      },
      { portalCustomerId: req.user.customerId },
    );
    return ok(res.data, res.pagination);
  }

  @Get('vas-orders/:id')
  async getMyVasOrder(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.vasService.detail(id, req.user.customerId));
  }

  @Post('vas-orders')
  async createMyVasOrder(@Req() req: PortalReq, @Body() body: CreateVasWorkOrderDto) {
    return ok(await this.vasService.create(body, { sub: req.user.sub }, req.user.customerId));
  }

  @Post('vas-orders/:id/confirm-quote')
  async confirmMyVasQuote(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.vasService.freezeMaterials(id, { sub: req.user.sub }, req.user.customerId));
  }

  @Post('vas-orders/:id/cancel')
  async cancelMyVasOrder(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Body() body: CancelVasDto,
  ) {
    return ok(await this.vasService.cancel(id, body ?? {}, { sub: req.user.sub }, req.user.customerId));
  }

  // ─── Sprint 2 (S2-T1 / S2-T2): Customer Portal Evidence & Discrepancy Confirmation ──

  @Get('receiving-discrepancies')
  async listMyReceivingDiscrepancies(
    @Req() req: PortalReq,
    @Query() query: ListDiscrepanciesQueryDto,
  ) {
    const res = await this.receivingDiscrepancies.listForCustomer(req.user.customerId, query);
    return ok(res.data, res.pagination);
  }

  @Post('receiving-discrepancies/:id/decide')
  async decideMyReceivingDiscrepancy(
    @Req() req: PortalReq,
    @Param('id') id: string,
    @Body() body: DecideDiscrepancyDto,
  ) {
    return ok(
      await this.receivingDiscrepancies.decideForCustomer(req.user.customerId, id, body, {
        sub: req.user.sub,
        email: req.user.email,
      }),
    );
  }

  @Get('evidence')
  async listMyEvidence(@Req() req: PortalReq, @Query() query: ListEvidenceQueryDto) {
    return ok(await this.evidenceService.listByEntityForCustomer(req.user.customerId, query));
  }

  @Get('evidence/:id/url')
  async getMyEvidenceSignedUrl(@Req() req: PortalReq, @Param('id') id: string) {
    return ok(await this.evidenceService.getSignedUrlForCustomer(req.user.customerId, id));
  }
}
