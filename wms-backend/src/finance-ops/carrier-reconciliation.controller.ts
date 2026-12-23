import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { CarrierReconciliationService } from './carrier-reconciliation.service';
import {
  GenerateClawbacksDto,
  ImportCarrierBillDto,
} from './dto/carrier-reconciliation.dto';

type StaffReq = { user?: { sub?: string } };

@RequireModule('billing')
@Controller('carrier-reconciliation')
export class CarrierReconciliationController {
  constructor(private readonly svc: CarrierReconciliationService) {}

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('imports')
  async listImports(
    @Query('carrier') carrier?: string,
    @Query('billingPeriod') billingPeriod?: string,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.listImports({ carrier, billingPeriod, status, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('margin-summary')
  async marginSummary(
    @Query('billingPeriod') billingPeriod?: string,
    @Query('carrier') carrier?: string,
    @Query('importId') importId?: string,
  ) {
    return ok(await this.svc.getMarginSummary({ billingPeriod, carrier, importId }));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('imports/:id')
  async getImportDetail(
    @Param('id') id: string,
    @Query('auditFlag') auditFlag?: string,
    @Query('customerId') customerId?: string,
    @Query('q') q?: string,
    @Query('unclawedOnly') unclawedOnly?: string,
  ) {
    return ok(
      await this.svc.getImportDetail(id, {
        auditFlag,
        customerId,
        q,
        unclawedOnly: unclawedOnly === 'true' || unclawedOnly === '1',
      }),
    );
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('imports')
  async importAndReconcile(@Body() dto: ImportCarrierBillDto, @Req() req: StaffReq) {
    return ok(await this.svc.importAndReconcile(dto, req.user));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('imports/:id/clawbacks')
  async generateClawbacks(
    @Param('id') id: string,
    @Body() dto: GenerateClawbacksDto,
    @Req() req: StaffReq,
  ) {
    return ok(await this.svc.generateClawbacks(id, dto, req.user));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post('imports/:id/close')
  async closeImport(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.svc.closeImport(id, req.user));
  }
}
