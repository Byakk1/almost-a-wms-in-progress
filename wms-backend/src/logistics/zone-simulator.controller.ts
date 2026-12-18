import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { ZoneSimulatorService } from './zone-simulator.service';
import { RunZoneSimulationDto } from './dto/zone-simulator.dto';

type StaffReq = { user?: { sub?: string } };

@Controller('zone-simulator')
export class ZoneSimulatorController {
  constructor(private readonly svc: ZoneSimulatorService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('options')
  async getOptions(@Query('carrier') carrier?: string) {
    return ok(await this.svc.getOptions(carrier));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Post('simulate')
  async simulate(@Body() dto: RunZoneSimulationDto, @Req() req: StaffReq) {
    return ok(await this.svc.simulate(dto, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('reports')
  async listReports(
    @Query('customerId') customerId?: string,
    @Query('carrier') carrier?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.listReports({ customerId, carrier, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE', 'CUSTOMER_SERVICE')
  @Get('reports/:id')
  async getReport(@Param('id') id: string) {
    return ok(await this.svc.getReport(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Delete('reports/:id')
  async deleteReport(@Param('id') id: string, @Req() req: StaffReq) {
    return ok(await this.svc.deleteReport(id, req.user));
  }
}
