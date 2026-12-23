import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import type { Actor } from '../users/users.service';
import { VasService } from './vas.service';
import {
  CancelVasDto,
  CreateVasFeeItemDto,
  CreateVasWorkOrderDto,
  QuoteVasDto,
  RejectVasQcDto,
  SubmitVasQcDto,
} from './dto/vas.dto';

@RequireModule('returnsVas')
@Controller('vas-orders')
export class VasController {
  constructor(private readonly svc: VasService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(
    @Query('status') status?: string,
    @Query('vasType') vasType?: string,
    @Query('customerId') customerId?: string,
    @Query('q') q?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.list({ status, vasType, customerId, q, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    return ok(await this.svc.detail(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateVasWorkOrderDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Post(':id/quote')
  async quote(@Param('id') id: string, @Body() body: QuoteVasDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.quote(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post(':id/freeze')
  async freeze(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.freezeMaterials(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/start')
  async start(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.startWork(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/submit-qc')
  async submitQc(@Param('id') id: string, @Body() body: SubmitVasQcDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.submitForQc(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/qc-reject')
  async rejectQc(@Param('id') id: string, @Body() body: RejectVasQcDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.rejectQc(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post(':id/qc-approve')
  async approveQc(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.approveQcAndComplete(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post(':id/cancel')
  async cancel(@Param('id') id: string, @Body() body: CancelVasDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.cancel(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'FINANCE')
  @Post(':id/fees')
  async addFee(@Param('id') id: string, @Body() body: CreateVasFeeItemDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.addFeeItem(id, body, req.user));
  }
}
