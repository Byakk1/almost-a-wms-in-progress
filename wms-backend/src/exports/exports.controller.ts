import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { ExportsService } from './exports.service';
import {
  CreateExportTemplateDto,
  CreateOrderExportJobDto,
  UpdateExportTemplateDto,
} from './dto/export.dto';
import type { Actor } from '../users/users.service';

const STAFF_ROLES = [
  'SUPER_ADMIN',
  'WAREHOUSE_ADMIN',
  'OPERATOR',
  'CUSTOMER_SERVICE',
  'FINANCE',
] as const;

@Controller('exports')
export class ExportsController {
  constructor(private readonly svc: ExportsService) {}

  @Roles(...STAFF_ROLES)
  @Get('fields')
  listFields() {
    return ok(this.svc.listAvailableFields());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('templates')
  async listTemplates() {
    return ok(await this.svc.listTemplates());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Post('templates')
  async createTemplate(@Body() body: CreateExportTemplateDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createTemplate(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'CUSTOMER_SERVICE')
  @Put('templates/:id')
  async updateTemplate(@Param('id') id: string, @Body() body: UpdateExportTemplateDto) {
    return ok(await this.svc.updateTemplate(id, body));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('templates/:id')
  async deleteTemplate(@Param('id') id: string) {
    return ok(await this.svc.deleteTemplate(id));
  }

  @Roles(...STAFF_ROLES)
  @Get('jobs')
  async listJobs() {
    return ok(await this.svc.listJobs());
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('orders')
  async exportOrders(@Body() body: CreateOrderExportJobDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createOrderExportJob(body ?? {}, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('jobs/:id/download')
  async downloadJob(@Param('id') id: string, @Res() res: Response) {
    const { fileName, csvContent } = await this.svc.getJobDownload(id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileName)}"`);
    res.send(csvContent);
  }
}
