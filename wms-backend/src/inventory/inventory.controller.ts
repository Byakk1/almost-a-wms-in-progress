import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ok } from '../common/api-response';
import { InventoryService } from './inventory.service';
import { Roles } from '../common/decorators/roles.decorator';
import { AdjustInventoryDto } from './dto/adjust-inventory.dto';
import { BulkImportOpeningStockDto } from './dto/bulk-import-opening-stock.dto';

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get()
  async list(
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
    @Query('sku') sku?: string,
    @Query('customerName') customerName?: string,
    @Query('locationCode') locationCode?: string,
    @Query('lowStockOnly') lowStockOnly?: string,
  ) {
    const result = await this.inventoryService.list({
      page,
      pageSize,
      sku,
      customerName,
      locationCode,
      lowStockOnly: lowStockOnly === 'true',
    });
    return ok(result.data, result.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get('opening-stock/import-template')
  openingStockImportTemplate() {
    return ok(this.inventoryService.getOpeningStockTemplate());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('opening-stock/bulk-import')
  async bulkImportOpeningStock(@Body() body: BulkImportOpeningStockDto) {
    return ok(await this.inventoryService.bulkImportOpeningStock(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('summary')
  async summary() {
    return ok(await this.inventoryService.summary());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('low-stock')
  async lowStock(@Query('sku') sku?: string, @Query('customerId') customerId?: string) {
    return ok(await this.inventoryService.lowStock({ sku, customerId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('expiring')
  async expiring(@Query('days') days?: string) {
    return ok(await this.inventoryService.expiring(Number(days ?? 30)));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'FINANCE')
  @Get('reconcile')
  async reconcile(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.inventoryService.reconcile(warehouseId));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('adjust')
  async adjust(@Body() body: AdjustInventoryDto) {
    return ok(await this.inventoryService.adjust(body));
  }
}