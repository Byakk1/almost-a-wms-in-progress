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
  CreateExportJobDto,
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

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE', 'FINANCE')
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
  @Post('jobs')
  async createJob(@Body() body: CreateExportJobDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createJob(body, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('jobs')
  async listJobs(@Req() req: { user: Actor }) {
    return ok(await this.svc.listJobs(req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('jobs/:id')
  async getJobDetail(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.getJobDetail(id, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Post('jobs/:id/retry')
  async retryJob(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.retryJob(id, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Post('orders')
  async exportOrders(@Body() body: CreateOrderExportJobDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createOrderExportJob(body ?? {}, req.user));
  }

  @Roles(...STAFF_ROLES)
  @Get('jobs/:id/download')
  async downloadJob(@Param('id') id: string, @Req() req: { user: Actor }, @Res() res: Response) {
    const result = await this.svc.getJobDownload(id, req.user);
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(result.fileName)}"`);
    if (result.fileSizeBytes !== null && result.fileSizeBytes !== undefined) {
      res.setHeader('Content-Length', String(result.fileSizeBytes));
    }

    if (result.stream) {
      result.stream.on('error', () => {
        if (!res.headersSent) {
          res.status(500).end();
        } else {
          res.destroy();
        }
      });
      result.stream.pipe(res);
      return;
    }

    res.send(result.legacyCsvContent ?? '');
  }
}
