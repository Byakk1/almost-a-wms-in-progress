import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { DepartmentsService } from './departments.service';
import { CreateDepartmentDto, UpdateDepartmentDto } from './dto/org-system.dto';

@Controller('departments')
export class DepartmentsController {
  constructor(private readonly svc: DepartmentsService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE', 'FINANCE')
  @Get()
  async list() {
    return ok(await this.svc.list());
  }

  @Roles('SUPER_ADMIN')
  @Post()
  async create(@Body() dto: CreateDepartmentDto) {
    return ok(await this.svc.create(dto));
  }

  @Roles('SUPER_ADMIN')
  @Put(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateDepartmentDto) {
    return ok(await this.svc.update(id, dto));
  }

  @Roles('SUPER_ADMIN')
  @Post(':id/assign-user')
  async assignUser(@Param('id') id: string, @Body() body: { userId: string }) {
    return ok(await this.svc.assignUser(id, body.userId));
  }
}
