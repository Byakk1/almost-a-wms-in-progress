import { Controller, Get, Query } from '@nestjs/common';
import { ok } from '../common/api-response';
import { DashboardService } from './dashboard.service';
import { Roles } from '../common/decorators/roles.decorator';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('stats')
  async stats(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.dashboardService.stats(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('trend')
  async trend(@Query('days') days?: number, @Query('warehouseId') warehouseId?: string) {
    return ok(await this.dashboardService.trend(days ?? 7, warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('todos')
  async todos(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.dashboardService.todos(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('warehouse-utilization')
  async warehouseUtilization(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.dashboardService.warehouseUtilization(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('kpi')
  async kpi(@Query('days') days?: number, @Query('warehouseId') warehouseId?: string) {
    return ok(await this.dashboardService.kpi(days ?? 30, warehouseId));
  }
}