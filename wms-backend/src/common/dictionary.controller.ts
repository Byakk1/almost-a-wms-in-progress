import { Controller, Get, Post, Put, Delete, Param, Body } from '@nestjs/common';
import { DictionaryService } from './dictionary.service';
import { ok } from './api-response';
import { Roles } from './decorators/roles.decorator';
import {
  BulkCreateDictionaryDto,
  CreateDictionaryDto,
  UpdateDictionaryDto,
} from './dto/dictionary.dto';

@Controller('dictionaries')
export class DictionaryController {
  constructor(private readonly dictService: DictionaryService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post()
  async create(@Body() body: CreateDictionaryDto) {
    const result = await this.dictService.create(body);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('bulk')
  async bulkCreate(@Body() body: BulkCreateDictionaryDto) {
    const result = await this.dictService.bulkCreate(body.items);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('categories')
  async listCategories() {
    const result = await this.dictService.listCategories();
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get('by-category/:category')
  async listByCategory(@Param('category') category: string) {
    const result = await this.dictService.listByCategory(category);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put(':id')
  async update(@Param('id') id: string, @Body() body: UpdateDictionaryDto) {
    const result = await this.dictService.update(id, body);
    return ok(result);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete(':id')
  async remove(@Param('id') id: string) {
    const result = await this.dictService.remove(id);
    return ok(result);
  }
}
