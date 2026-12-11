import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { WarehousesService } from './warehouses.service';
import { Roles } from '../common/decorators/roles.decorator';
import {
  CreateWarehouseDto,
  ToggleWarehouseStatusDto,
  UpdateWarehouseDto,
} from './dto/warehouse.dto';
import type { Actor } from '../users/users.service';

@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly svc: WarehousesService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list(@Query('includeInactive') includeInactive?: string) {
    const showAll = includeInactive === 'true' || includeInactive === '1';
    return ok(await this.svc.list(showAll));
  }

  @Roles('SUPER_ADMIN')
  @Post()
  async create(@Body() body: CreateWarehouseDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.create(body, req.user));
  }

  @Roles('SUPER_ADMIN')
  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateWarehouseDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.update(id, body, req.user));
  }

  @Roles('SUPER_ADMIN')
  @Put(':id/status')
  async setStatus(
    @Param('id') id: string,
    @Body() body: ToggleWarehouseStatusDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.setStatus(id, body, req.user));
  }
}
