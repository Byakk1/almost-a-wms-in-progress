import { RequireModule } from '../common/decorators/require-module.decorator';
import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { TransitOrdersService } from './transit-orders.service';
import { Roles } from '../common/decorators/roles.decorator';
import { ok } from '../common/api-response';
import {
  CreateTransitOrderDto,
  ReceiveTransitOrderDto,
  ShipTransitOrderDto,
} from './dto/transit-order.dto';

@RequireModule('fbaTransit')
@Controller('transit-orders')
export class TransitOrdersController {
  constructor(private readonly transitOrdersService: TransitOrdersService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('status') status?: string,
  ) {
    const result = await this.transitOrdersService.list({ page, pageSize, status });
    return ok(result.data, result.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post()
  async create(@Body() body: CreateTransitOrderDto) {
    return ok(await this.transitOrdersService.create(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get(':id')
  async detail(@Param('id') id: string) {
    const result = await this.transitOrdersService.detail(id);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put(':id/receive')
  async receive(
    @Param('id') id: string,
    @Body() body: ReceiveTransitOrderDto,
  ) {
    const result = await this.transitOrdersService.receive(id, body.items);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put(':id/ship')
  async ship(
    @Param('id') id: string,
    @Body() body: ShipTransitOrderDto,
  ) {
    const result = await this.transitOrdersService.ship(id, body.trackingNo);
    return ok(result);
  }
}
