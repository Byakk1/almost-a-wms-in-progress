import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ok } from '../common/api-response';
import { LocationsService } from './locations.service';
import { Roles } from '../common/decorators/roles.decorator';
import { CreateLocationDto, UpdateLocationDto } from './dto/location.dto';
import { BulkImportLocationsDto } from './dto/bulk-import-locations.dto';

@Controller('locations')
export class LocationsController {
  constructor(private readonly locationsService: LocationsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Get()
  async list(
    @Query('floor') floor?: number,
    @Query('status') status?: 'EMPTY' | 'OCCUPIED' | 'RESERVED' | 'DISABLED',
    @Query('warehouseId') warehouseId?: string,
  ) {
    return ok(await this.locationsService.list({ floor, status, warehouseId }));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Get('import-template')
  importTemplate() {
    return ok(this.locationsService.getImportTemplate());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('bulk-import')
  async bulkImport(@Body() body: BulkImportLocationsDto) {
    return ok(await this.locationsService.bulkImport(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post()
  async create(@Body() body: CreateLocationDto) {
    return ok(await this.locationsService.create(body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put(':id')
  async update(@Param('id') id: string, @Body() body: UpdateLocationDto) {
    return ok(await this.locationsService.update(id, body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string) {
    return ok(await this.locationsService.remove(id));
  }
}