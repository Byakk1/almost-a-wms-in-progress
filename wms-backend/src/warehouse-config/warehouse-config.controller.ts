import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { WarehouseConfigService } from './warehouse-config.service';
import {
  ConsumePackagingDto,
  CreateLocationTypeDto,
  CreatePackagingMaterialDto,
  CreatePickCartDto,
  CreateWarehouseZoneDto,
  RestockPackagingDto,
  UpdateLocationTypeDto,
  UpdatePackagingMaterialDto,
  UpdatePickCartDto,
  UpdateWarehouseZoneDto,
} from './dto/warehouse-config.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('warehouse-config')
export class WarehouseConfigController {
  constructor(private readonly svc: WarehouseConfigService) {}

  @Roles(...STAFF_ROLES)
  @Get('zones')
  async listZones(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.listZones(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('zones')
  async createZone(@Body() body: CreateWarehouseZoneDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createZone(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('zones/:id')
  async updateZone(
    @Param('id') id: string,
    @Body() body: UpdateWarehouseZoneDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateZone(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('zones/:id')
  async deleteZone(@Param('id') id: string) {
    return ok(await this.svc.deleteZone(id));
  }

  @Roles(...STAFF_ROLES)
  @Get('location-types')
  async listLocationTypes(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.listLocationTypes(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('location-types')
  async createLocationType(@Body() body: CreateLocationTypeDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createLocationType(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('location-types/:id')
  async updateLocationType(
    @Param('id') id: string,
    @Body() body: UpdateLocationTypeDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updateLocationType(id, body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('packaging')
  async listPackaging(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.listPackagingMaterials(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('packaging')
  async createPackaging(@Body() body: CreatePackagingMaterialDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createPackagingMaterial(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('packaging/:id')
  async updatePackaging(
    @Param('id') id: string,
    @Body() body: UpdatePackagingMaterialDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updatePackagingMaterial(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('packaging/:id/restock')
  async restockPackaging(
    @Param('id') id: string,
    @Body() body: RestockPackagingDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.restockPackaging(id, body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('packaging/consumptions')
  async listConsumptions(
    @Query('customerId') customerId?: string,
    @Query('orderNo') orderNo?: string,
  ) {
    return ok(await this.svc.listPackagingConsumptions({ customerId, orderNo }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('packaging/consume')
  async consumePackaging(@Body() body: ConsumePackagingDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.consumePackaging(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('pick-carts')
  async listPickCarts(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.listPickCarts(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('pick-carts')
  async createPickCart(@Body() body: CreatePickCartDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createPickCart(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Put('pick-carts/:id')
  async updatePickCart(
    @Param('id') id: string,
    @Body() body: UpdatePickCartDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updatePickCart(id, body, req.user));
  }
}
