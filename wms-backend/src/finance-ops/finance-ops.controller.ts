import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { FinanceTemplatesService } from './finance-templates.service';
import { ReceivablesService } from './receivables.service';
import { ProfitabilityService } from './profitability.service';
import { CreditNotesService } from './credit-notes.service';
import { GlobalFinanceService } from './global-finance.service';
import {
  CreateBillDisputeDto,
  CreateBillingEntityDto,
  CreateCreditNoteDto,
  ResolveBillDisputeDto,
  RunArDunningDto,
  SyncAccountingDto,
  SyncFxFeedDto,
  UpdateBillingEntityDto,
} from './dto/global-finance.dto';
import {
  AddZoneSchemeEntriesDto,
  ApplyWeightTemplateDto,
  AssignPricePackageDto,
  CreateBillTemplateDto,
  CreateCreditAppDto,
  CreateCurrencyExchangeDto,
  CreateFreightQuoteDto,
  CreateFuelRateDto,
  CreateManualChargeDto,
  CreatePaymentNoticeDto,
  CreatePricePackageDto,
  CreateWeightBandTemplateDto,
  CreateZoneSchemeDto,
  RejectReasonDto,
  ReviewCreditAppDto,
  VerifyPaymentNoticeDto,
} from './dto/finance-ops.dto';

type StaffReq = { user?: { sub?: string; role?: string } };

@RequireModule('billing')
@Controller('finance-ops')
export class FinanceOpsController {
  constructor(
    private readonly templates: FinanceTemplatesService,
    private readonly receivables: ReceivablesService,
    private readonly profitability: ProfitabilityService,
    private readonly creditNotes: CreditNotesService,
    private readonly globalFinance: GlobalFinanceService,
  ) {}

  // ─── Zone Schemes & Weight Templates (M6.2) ──────────────────────────

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('zone-schemes')
  async listZoneSchemes() {
    return ok(await this.templates.listZoneSchemes());
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('zone-schemes')
  async createZoneScheme(@Body() dto: CreateZoneSchemeDto) {
    return ok(await this.templates.createZoneScheme(dto));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('zone-schemes/:id/entries')
  async addZoneEntries(@Param('id') id: string, @Body() body: AddZoneSchemeEntriesDto) {
    return ok(await this.templates.addZoneSchemeEntries(id, body.entries));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('zone-schemes/:id/apply/:rateCardId')
  async applyZoneScheme(@Param('id') id: string, @Param('rateCardId') rateCardId: string) {
    return ok(await this.templates.applyZoneSchemeToRateCard(id, rateCardId));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('weight-templates')
  async listWeightTemplates() {
    return ok(await this.templates.listWeightTemplates());
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('weight-templates')
  async createWeightTemplate(@Body() dto: CreateWeightBandTemplateDto) {
    return ok(await this.templates.createWeightTemplate(dto));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('weight-templates/:id/apply/:rateCardId')
  async applyWeightTemplate(
    @Param('id') id: string,
    @Param('rateCardId') rateCardId: string,
    @Body() dto: ApplyWeightTemplateDto,
  ) {
    return ok(await this.templates.applyWeightTemplateToRateCard(id, rateCardId, dto));
  }

  // ─── Fuel Surcharge Rates (M6.3) ─────────────────────────────────────

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('fuel-rates')
  async listFuelRates(@Query('carrier') carrier?: string) {
    return ok(await this.templates.listFuelRates(carrier));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('fuel-rates')
  async createFuelRate(@Body() dto: CreateFuelRateDto) {
    return ok(await this.templates.createFuelRate(dto));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Put('fuel-rates/:id/toggle')
  async toggleFuelRate(@Param('id') id: string, @Body() body: { isActive: boolean }) {
    return ok(await this.templates.toggleFuelRate(id, Boolean(body.isActive)));
  }

  // ─── Price Packages & Quotes (M6.4) ──────────────────────────────────

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('price-packages')
  async listPricePackages() {
    return ok(await this.templates.listPricePackages());
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('price-packages')
  async createPricePackage(@Body() dto: CreatePricePackageDto) {
    return ok(await this.templates.createPricePackage(dto));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('price-packages/:id/assign')
  async assignPricePackage(@Param('id') id: string, @Body() dto: AssignPricePackageDto) {
    return ok(await this.templates.assignPackageToCustomer(id, dto));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('quotes')
  async listQuotes(@Query('customerId') customerId?: string) {
    return ok(await this.templates.listFreightQuotes(customerId));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('quotes')
  async createQuote(@Body() dto: CreateFreightQuoteDto, @Req() req: StaffReq) {
    return ok(await this.templates.createFreightQuote(dto, req.user?.sub));
  }

  // ─── Bill Templates (M6.5) ───────────────────────────────────────────

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('bill-templates')
  async listBillTemplates() {
    return ok(await this.templates.listBillTemplates());
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('bill-templates')
  async createBillTemplate(@Body() dto: CreateBillTemplateDto) {
    return ok(await this.templates.createBillTemplate(dto));
  }

  // ─── Payment Notices & FX Exchange (M6.6) ────────────────────────────

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('payment-notices')
  async listPaymentNotices(@Query('customerId') customerId?: string, @Query('status') status?: string) {
    return ok(await this.receivables.listPaymentNotices({ customerId, status }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('payment-notices')
  async createPaymentNotice(@Body() dto: CreatePaymentNoticeDto, @Req() req: StaffReq) {
    return ok(await this.receivables.createPaymentNotice(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('payment-notices/:id/verify')
  async verifyPaymentNotice(
    @Param('id') id: string,
    @Body() dto: VerifyPaymentNoticeDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.receivables.verifyPaymentNotice(id, dto, req.user?.sub, req.user?.role));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('payment-notices/:id/reject')
  async rejectPaymentNotice(@Param('id') id: string, @Body() dto: RejectReasonDto, @Req() req: StaffReq) {
    return ok(await this.receivables.rejectPaymentNotice(id, dto.reason, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('currency-exchanges')
  async listCurrencyExchanges(@Query('customerId') customerId?: string) {
    return ok(await this.receivables.listCurrencyExchanges(customerId));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('currency-exchanges')
  async createManualExchange(@Body() dto: CreateCurrencyExchangeDto, @Req() req: StaffReq) {
    return ok(await this.receivables.createManualExchange(dto, req.user?.sub));
  }

  // ─── Manual Charges, Storage Fees, Fee Ledger & Credit Apps (M6.7) ───

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('manual-charges')
  async listManualCharges(@Query('customerId') customerId?: string, @Query('status') status?: string) {
    return ok(await this.receivables.listManualCharges({ customerId, status }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('manual-charges')
  async createManualCharge(@Body() dto: CreateManualChargeDto, @Req() req: StaffReq) {
    return ok(await this.receivables.createManualCharge(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('manual-charges/:id/void')
  async voidManualCharge(@Param('id') id: string) {
    return ok(await this.receivables.voidManualCharge(id));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('credit-applications')
  async listCreditApplications(@Query('customerId') customerId?: string, @Query('status') status?: string) {
    return ok(await this.receivables.listCreditApplications({ customerId, status }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('credit-applications')
  async createCreditApplication(@Body() dto: CreateCreditAppDto, @Req() req: StaffReq) {
    return ok(await this.receivables.createCreditApplication(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-applications/:id/approve')
  async approveCreditApplication(
    @Param('id') id: string,
    @Body() dto: ReviewCreditAppDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.receivables.approveCreditApplication(id, dto, req.user?.sub, req.user?.role));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-applications/:id/reject')
  async rejectCreditApplication(@Param('id') id: string, @Body() dto: RejectReasonDto, @Req() req: StaffReq) {
    return ok(await this.receivables.rejectCreditApplication(id, dto.reason, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('storage-fees')
  async queryStorageFees(@Query('customerId') customerId?: string, @Query('period') period?: string) {
    return ok(await this.receivables.queryStorageFees({ customerId, period }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('fee-ledger')
  async queryFeeLedger(@Query('customerId') customerId?: string, @Query('period') period?: string) {
    return ok(await this.receivables.queryFeeLedger({ customerId, period }));
  }

  // ─── PRD-312: Customer Real Contribution P&L & LMS Lite ──────────────

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Get('customer-pnl')
  async customerPnl(
    @Query('period') period?: string,
    @Query('warehouseId') warehouseId?: string,
    @Query('reportingCurrency') reportingCurrency?: string,
  ) {
    return ok(await this.profitability.customerPnl({ period, warehouseId, reportingCurrency }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'WAREHOUSE_ADMIN')
  @Get('lms-leaderboard')
  async lmsLeaderboard(@Query('period') period?: string, @Query('warehouseId') warehouseId?: string) {
    return ok(await this.profitability.lmsLeaderboard({ period, warehouseId }));
  }

  // ─── PRD-407: Multi-Entity Billing, Credit Notes, Disputes, AR Aging, QBO/Xero & FX ──

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('billing-entities')
  async listBillingEntities() {
    return ok(await this.globalFinance.listBillingEntities());
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('billing-entities')
  async createBillingEntity(@Body() dto: CreateBillingEntityDto, @Req() req: StaffReq) {
    return ok(await this.globalFinance.createBillingEntity(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Put('billing-entities/:id')
  async updateBillingEntity(
    @Param('id') id: string,
    @Body() dto: UpdateBillingEntityDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.globalFinance.updateBillingEntity(id, dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('credit-notes')
  async listCreditNotes(
    @Query('customerId') customerId?: string,
    @Query('billId') billId?: string,
    @Query('status') status?: string,
  ) {
    return ok(await this.creditNotes.listCreditNotes({ customerId, billId, status }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-notes')
  async createCreditNote(@Body() dto: CreateCreditNoteDto, @Req() req: StaffReq) {
    return ok(await this.creditNotes.createCreditNote(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-notes/:id/approve')
  async approveCreditNote(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.creditNotes.approveCreditNote(id, req.user?.sub, req.user?.role));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-notes/:id/apply')
  async applyCreditNote(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.creditNotes.applyCreditNote(id, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('credit-notes/:id/void')
  async voidCreditNote(@Param('id') id: string, @Body() body: { reason?: string }, @Req() req: StaffReq) {
    return ok(await this.creditNotes.voidCreditNote(id, body?.reason, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('disputes')
  async listBillDisputes(
    @Query('customerId') customerId?: string,
    @Query('billId') billId?: string,
    @Query('status') status?: string,
  ) {
    return ok(await this.creditNotes.listBillDisputes({ customerId, billId, status }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('disputes')
  async createBillDispute(@Body() dto: CreateBillDisputeDto, @Req() req: StaffReq) {
    return ok(await this.creditNotes.createBillDispute(dto, { operatorId: req.user?.sub }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('disputes/:id/review')
  async reviewBillDispute(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.creditNotes.reviewBillDispute(id, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('disputes/:id/resolve')
  async resolveBillDispute(
    @Param('id') id: string,
    @Body() dto: ResolveBillDisputeDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.creditNotes.resolveBillDispute(id, dto, req.user?.sub, req.user?.role));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Get('ar-aging')
  async getArAging(@Query('asOf') asOf?: string) {
    return ok(await this.globalFinance.getArAging(asOf));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('ar-dunning/run')
  async runArDunning(@Body() dto: RunArDunningDto, @Req() req: StaffReq) {
    return ok(await this.globalFinance.runArDunning(dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('accounting/sync-bill/:billId')
  async syncBillToAccounting(
    @Param('billId') billId: string,
    @Body() dto: SyncAccountingDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.globalFinance.syncBillToAccounting(billId, dto, req.user?.sub));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Get('accounting/gl-journal')
  async exportGlJournal(@Query('period') period?: string) {
    return ok(await this.globalFinance.exportGlJournal({ period }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('fx-history')
  async listFxRateHistory(@Query('currencyCode') currencyCode?: string, @Query('limit') limit?: string) {
    return ok(await this.globalFinance.listFxRateHistory({ currencyCode, limit: limit ? Number(limit) : undefined }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('fx-sync')
  async syncFxRates(@Body() dto: SyncFxFeedDto, @Req() req: StaffReq) {
    return ok(await this.globalFinance.syncFxRatesFromFeed(dto, req.user?.sub));
  }
}
