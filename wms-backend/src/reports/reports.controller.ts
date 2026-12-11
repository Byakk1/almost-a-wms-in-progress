import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { ReportsService } from './reports.service';
import { ExportReportDto } from './dto/reports.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('reports')
export class ReportsController {
  constructor(private readonly svc: ReportsService) {}

  @Roles(...STAFF_ROLES)
  @Get('daily-summary')
  async dailySummary(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.dailySummary({ startDate, endDate, customerId }));
  }

  @Roles(...STAFF_ROLES)
  @Get('daily-shipments')
  async dailyShipments(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.dailyShipments({ startDate, endDate, customerId }));
  }

  @Roles(...STAFF_ROLES)
  @Get('daily-shipping-fees')
  async dailyShippingFees(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.dailyShippingFees({ startDate, endDate, customerId }));
  }

  @Roles(...STAFF_ROLES)
  @Get('inbound-details')
  async inboundDetails(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.inboundDetails({ startDate, endDate, customerId }));
  }

  @Roles(...STAFF_ROLES)
  @Get('sku-turnover')
  async skuTurnover(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('customerId') customerId?: string,
  ) {
    return ok(await this.svc.skuTurnover({ startDate, endDate, customerId }));
  }

  @Roles(...STAFF_ROLES)
  @Post('export')
  async exportReport(@Body() body: ExportReportDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.exportReport(body, req.user));
  }
}
