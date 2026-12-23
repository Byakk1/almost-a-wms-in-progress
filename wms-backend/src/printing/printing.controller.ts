import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ok } from '../common/api-response';
import { Roles } from '../common/decorators/roles.decorator';
import { PrintingService } from './printing.service';
import {
  CreatePrinterProfileDto,
  PrintDocumentDto,
  SyncOrderLabelDto,
  UpdatePrinterProfileDto,
} from './dto/printing.dto';
import { GenerateBarcodeBatchDto } from './dto/barcode-batch.dto';
import type { Actor } from '../users/users.service';

@Controller('printing')
export class PrintingController {
  constructor(private readonly svc: PrintingService) {}

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('printers')
  async listPrinters(@Query('includeInactive') includeInactive?: string) {
    return ok(await this.svc.listPrinters(includeInactive === 'true' || includeInactive === '1'));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Post('printers')
  async createPrinter(@Body() body: CreatePrinterProfileDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.createPrinter(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Put('printers/:id')
  async updatePrinter(
    @Param('id') id: string,
    @Body() body: UpdatePrinterProfileDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.updatePrinter(id, body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN')
  @Delete('printers/:id')
  async deletePrinter(@Param('id') id: string, @Req() req: { user: Actor }) {
    return ok(await this.svc.deletePrinter(id, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('logs')
  async listLogs(
    @Query('docType') docType?: string,
    @Query('q') q?: string,
    @Query('page') page?: number,
    @Query('pageSize') pageSize?: number,
  ) {
    const res = await this.svc.listLogs({ docType, q, page, pageSize });
    return ok(res.data, res.pagination);
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Post('print')
  async print(@Body() body: PrintDocumentDto, @Req() req: { user: Actor }) {
    return ok(await this.svc.printDocument(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('orders/:id/sync-label')
  async syncLabel(
    @Param('id') id: string,
    @Body() body: SyncOrderLabelDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.syncOrderLabel(id, body ?? {}, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('manifests/:id/scan-form')
  async manifestScanForm(@Param('id') id: string) {
    return ok(await this.svc.getManifestScanForm(id));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR')
  @Post('barcodes/batch')
  async generateBarcodeBatch(
    @Body() body: GenerateBarcodeBatchDto,
    @Req() req: { user: Actor },
  ) {
    return ok(await this.svc.generateBarcodeBatch(body, req.user));
  }

  @Roles('SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'OPERATOR', 'CUSTOMER_SERVICE')
  @Get('demo-barcode-sheet')
  async demoBarcodeSheet(@Query('warehouseId') warehouseId?: string) {
    return ok(await this.svc.generateDemoBarcodeSheet(warehouseId));
  }
}
