import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { ReceivingDiscrepanciesService } from './receiving-discrepancies.service';
import {
  DecideDiscrepancyDto,
  ListDiscrepanciesQueryDto,
  RequestCustomerDiscrepancyDto,
  ResolveDiscrepancyDto,
} from './dto/receiving-discrepancy.dto';

interface ActorReq {
  user?: { sub?: string; email?: string; role?: string };
}

/**
 * S2-T2: Staff Receiving Discrepancy Workbench.
 * Strictly internal staff roles (excludes CUSTOMER; portal uses /portal/receiving-discrepancies).
 */
@Controller('receiving-discrepancies')
export class ReceivingDiscrepanciesController {
  constructor(private readonly svc: ReceivingDiscrepanciesService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(@Query() query: ListDiscrepanciesQueryDto) {
    const res = await this.svc.list(query);
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/request-customer')
  async requestCustomer(
    @Param('id') id: string,
    @Body() body: RequestCustomerDiscrepancyDto,
    @Req() req: ActorReq,
  ) {
    return ok(await this.svc.requestCustomer(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/decide')
  async decide(
    @Param('id') id: string,
    @Body() body: DecideDiscrepancyDto,
    @Req() req: ActorReq,
  ) {
    return ok(await this.svc.decide(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/resolve')
  async resolve(
    @Param('id') id: string,
    @Body() body: ResolveDiscrepancyDto,
    @Req() req: ActorReq,
  ) {
    return ok(await this.svc.resolve(id, body ?? {}, req.user));
  }
}
