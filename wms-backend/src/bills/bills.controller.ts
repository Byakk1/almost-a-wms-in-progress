import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { BillsService } from './bills.service';
import { Roles } from '../common/decorators/roles.decorator';
import { ok } from '../common/api-response';
import { FinalizeBillDto, GenerateBillDto, ListBillsQueryDto } from './dto/bill.dto';

type StaffReq = { user?: { sub?: string; role?: string } };

/**
 * Role split (PRD §10 decision 7): generating and reading a bill is a service
 * function CS may perform; confirming cash receipt (mark-paid) and closing a
 * provisional bill (finalize) are internal-control functions reserved for
 * FINANCE + SUPER_ADMIN. permissions.ts mirrors this as 'bill.pay' / 'bill.finalize'.
 *
 * CUSTOMER is admitted to none of it: a user row has no link to a customer yet, so
 * nothing could limit such an account to its own bills. It returns with that link.
 */
@RequireModule('billing')
@Controller('bills')
export class BillsController {
  constructor(private readonly billsService: BillsService) {}

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('generate')
  async generateBill(@Body() body: GenerateBillDto, @Req() req?: StaffReq) {
    const result = await this.billsService.generateMonthlyBill(
      body.customerId, body.period, body.actuals ?? [], body.confirmations ?? [], req?.user?.sub, req?.user?.role,
    );
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get()
  async listBills(@Query() q: ListBillsQueryDto) {
    const { data, pagination } = await this.billsService.listBills(q);
    return ok(data, pagination);
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('unbilled')
  async previewUnbilled(@Query('customerId') customerId: string, @Query('period') period: string) {
    return ok(await this.billsService.previewUnbilled(customerId, period));
  }

  @Roles('SUPER_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get(':id')
  async getBill(@Param('id') id: string) {
    return ok(await this.billsService.getBill(id));
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post(':id/finalize')
  async finalize(@Param('id') id: string, @Body() body: FinalizeBillDto, @Req() req?: StaffReq) {
    return ok(
      await this.billsService.finalize(
        id, body.actuals ?? [], body.confirmations ?? [], req?.user?.sub, req?.user?.role,
      ),
    );
  }

  @Roles('SUPER_ADMIN', 'FINANCE')
  @Post(':id/mark-paid')
  async markPaid(@Param('id') id: string, @Req() req?: StaffReq) {
    return ok(await this.billsService.markPaid(id, req?.user?.sub));
  }
}
